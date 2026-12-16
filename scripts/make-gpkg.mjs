/**
 * Build a valid BNG Service template GeoPackage of an arbitrary size.
 *
 * The upload scenarios need files that get all the way through validation — a
 * file rejected at the format gate exits before the expensive work and would
 * measure nothing. Rather than hand-roll one, this drives `bng-library`, the
 * same generator the harness CLI and the digital prototype use, so the fixtures
 * a perf run measures are the fixtures the team already generates by hand.
 *
 * The library also owns the scope invariant: its random draws come from
 * `IN_SCOPE_HABITATS` / `IN_SCOPE_HEDGE_TYPES` / `IN_SCOPE_RIVER_TYPES`, so a
 * generated file can never carry the High / V.High distinctiveness the service
 * rejects. Pinning a habitat here by hand would silently drift the day that
 * rule changed.
 *
 * The default sizes are committed as fixtures/ (see gen-fixtures.mjs); this
 * remains the generator behind them, and the run-time fallback for any other
 * size asked for via UPLOAD_SIZES.
 */
import { writeFileSync } from 'node:fs'
import {
  FORMAT_BNG_SERVICE,
  STAGE_POST_INTERVENTION,
  generateSyntheticGpkg,
  setMode
} from 'bng-library'

// The library defaults to its CLI logger, which prints a generation banner to
// *stdout*. stage-uploads.mjs emits `uploadId_<label>=<uuid>` lines on stdout
// for entrypoint.sh to parse into JMeter properties, so a banner there would
// corrupt the run. Silence it — this module is a library caller, not the CLI.
setMode('silent')

// A patch of open country near Cambridge, comfortably inside England so the
// backend's containment check passes. Metres, British National Grid.
const SITE_CENTRE = [545000, 258000]

// Individual trees are a separate layer the upload path does not exercise, and
// every one is another rejection-sampled point — cost without signal here.
const NO_TREES = 0

/**
 * Write a BNG Service template GeoPackage with `parcels` habitat parcels to
 * `filePath`: ONE file holding both the Baseline and the Post-Intervention
 * tables, the file a user uploads.
 *
 * Generation is seeded so a rerun of the same size produces a byte-identical
 * file: two runs that disagree are then a change in the service, not a change
 * in the fixture. `seed` defaults to the parcel count, which keeps each step of
 * a size ramp distinct while staying reproducible. The template's own additions (vertical habitats,
 * comments, Enhanced trees, habitats that get worse) are kept, because a real
 * template file carries them; the irreplaceable parcel and tree are not,
 * because the service refuses an irreplaceable habitat at upload and a file
 * refused there measures nothing.
 *
 * The same file serves both endpoints: /baseline/validate reads only its
 * Baseline tables, /post-intervention/validate validates both stages and the
 * lineage between them, so there is no pair to keep in step.
 *
 * @param {string} filePath where to write the file
 * @param {number} parcels how many habitat parcels it should contain
 * @param {{ seed?: number }} [options]
 * @returns {{ path: string, parcels: number, bytes: number, generationMs: number }}
 */
export function makeGeoPackage(filePath, parcels, { seed } = {}) {
  const startedAt = process.hrtime.bigint()
  const { buffer } = generateSyntheticGpkg({
    format: FORMAT_BNG_SERVICE,
    stage: STAGE_POST_INTERVENTION,
    numParcels: parcels,
    numTrees: NO_TREES,
    centre: SITE_CENTRE,
    seed: seed ?? parcels,
    irreplaceableLayers: []
  })
  writeFileSync(filePath, buffer)
  const generationMs = Math.round(
    Number(process.hrtime.bigint() - startedAt) / 1e6
  )
  return { path: filePath, parcels, bytes: buffer.length, generationMs }
}

// CLI: node scripts/make-gpkg.mjs <parcels> <outFile>
if (process.argv[1]?.endsWith('make-gpkg.mjs')) {
  const [parcelsArg, outArg] = process.argv.slice(2)
  const parcels = Number(parcelsArg ?? 100)
  const out = outArg ?? `template-${parcels}.gpkg`
  const result = makeGeoPackage(out, parcels)
  console.log(
    `${result.path}: ${result.parcels} parcels, ` +
      `${(result.bytes / 1024).toFixed(0)} KB, ${result.generationMs} ms`
  )
}
