import express from 'express'
import type { DB } from './database.js'
import { defaults, preferences } from '../shared/nutrition.js'
export function nutritionApi(db: DB) {
  const router = express.Router()
  router.get('/', async (_, res) => {
    const row = (await db.query("SELECT value FROM app_settings WHERE key='nutrient-windows'"))
      .rows[0]
    res.json(row?.value ?? defaults)
  })
  router.put('/', async (req, res) => {
    const settings = preferences(req.body)
    await db.query(
      "INSERT INTO app_settings(key,value) VALUES('nutrient-windows',$1::jsonb) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [JSON.stringify(settings)]
    )
    res.json(settings)
  })
  return router
}
