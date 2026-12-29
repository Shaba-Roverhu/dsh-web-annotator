import {createRequire} from 'node:module'
import {annotationFields} from './src/config.js'

// DSH supplies this peer for linked and installed bundles. Standalone offline
// package checks can still import the entry without a Harness installation.
const require = createRequire(import.meta.url)
let Schema
try {
  Schema = require('@deepseek-ai/schemastery')
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND' || !error.message.includes("'@deepseek-ai/schemastery'")) throw error
}

export const Config = Schema?.object(Object.fromEntries(Object.entries(annotationFields).map(([key, field]) => {
  const type = field.choices ? Schema.union(Object.keys(field.choices))
    : typeof field.default === 'boolean' ? Schema.boolean() : Schema.natural().min(field.min).max(field.max)
  return [key, type.description(field.label).default(field.default).volatile()]
})))

export function apply(ctx) {
  if (!Config) return
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({auto:false}, ctx.fiber))
  })
}
