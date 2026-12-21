"""Regenerate the optional reference catalogue from USDA SR Legacy April 2018 CSV."""
import csv
import io
import json
import sys
import zipfile

names = {
    170685: 'Гречка, сухая', 170686: 'Гречка, варёная',
    169757: 'Рис белый длиннозёрный, варёный без соли',
    173709: 'Тунец светлый, консервы в воде без жидкости',
    169214: 'Кукуруза консервированная без жидкости', 169230: 'Чеснок сырой',
    170904: 'Кефир LIFEWAY нежирный', 170894: 'Йогурт греческий обезжиренный',
    171304: 'Йогурт греческий цельномолочный', 172217: 'Молоко 3,25% без обогащения',
    173944: 'Банан', 171688: 'Яблоко с кожурой', 169097: 'Апельсин', 171705: 'Авокадо',
    168409: 'Огурец с кожурой', 168462: 'Шпинат сырой', 169975: 'Капуста сырая',
    170108: 'Перец сладкий красный сырой', 170379: 'Брокколи сырая',
    170393: 'Морковь сырая', 170457: 'Помидор сырой',
    170438: 'Картофель в мундире без кожуры, варёный без соли',
    169414: 'Семена льна', 170187: 'Грецкий орех', 170567: 'Миндаль',
    171025: 'Масло подсолнечное, линолевая кислота около 65%',
    171413: 'Масло оливковое', 171477: 'Куриная грудка запечённая без кожи',
    171793: 'Котлета из говядины 90/10, на сковороде',
    172421: 'Чечевица варёная без соли', 172688: 'Хлеб цельнозерновой',
    173424: 'Яйцо вкрутую', 175168: 'Лосось атлантический фермерский запечённый',
}
keys = {
    1008: 'kcal', 1003: 'protein', 1004: 'fat', 1005: 'carbs', 1079: 'fiber',
    1087: 'ca', 1089: 'fe', 1090: 'mg', 1091: 'p', 1092: 'k', 1093: 'na',
    1095: 'zn', 1098: 'cu', 1100: 'iodine', 1101: 'mn', 1103: 'se', 1106: 'a',
    1109: 'e', 1114: 'd', 1162: 'c', 1165: 'b1', 1166: 'b2', 1175: 'b6',
    1178: 'b12', 1180: 'choline', 1185: 'vitK', 1190: 'folate', 1316: 'la', 1404: 'ala'
}
with zipfile.ZipFile(sys.argv[1]) as archive:
    def rows(filename):
        path = next(p for p in archive.namelist() if p.endswith('/' + filename))
        with archive.open(path) as stream:
            yield from csv.DictReader(io.TextIOWrapper(stream, encoding='utf-8-sig'))

    foods = {}
    for row in rows('food.csv'):
        i = int(row['fdc_id'])
        if i in names:
            foods[i] = dict(name=names[i], source=f"USDA SR Legacy · FDC {i} · {row['description']}")
    assert set(foods) == set(names)
    for row in rows('food_nutrient.csv'):
        i, n = int(row['fdc_id']), int(row['nutrient_id'])
        if i in foods and n in keys and row['amount']:
            foods[i][keys[n]] = float(row['amount'])
    print(json.dumps([foods[i] for i in names], ensure_ascii=False, indent=2))
