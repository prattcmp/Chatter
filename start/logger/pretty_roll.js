import pinoPretty from 'pino-pretty'
import roll from 'pino-roll'

/**
 * Pino transport that formats records with pino-pretty and writes them
 * to a pino-roll stream, so log files are human-readable and rotated.
 *
 * Plain JS on purpose: Pino loads transports by file path inside a
 * worker thread, which may not have the TypeScript loader. Options
 * cross that thread boundary, so they must be plain data.
 *
 * Used in non-production only (see config/logger.ts).
 */
export default async function prettyRoll({ roll: rollOptions, ...prettyOptions }) {
  const destination = await roll(rollOptions)
  return pinoPretty({ ...prettyOptions, destination })
}
