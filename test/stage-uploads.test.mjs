/**
 * The pure half of staging: what it will accept as a pool spec, and which
 * features it considers safe to edit repeatedly.
 *
 * The network half is not covered here — it needs a live backend, an uploader
 * and a virus scanner. What is covered is the part that decides, silently and
 * before any of that, whether a phase gets a pool at all.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, describe } from 'node:test'

import {
  describeError,
  editableHabitats,
  formatRefusalMessage,
  isNetworkError,
  manifestEntry,
  preflightFailureMessage,
  parsePreparedSizes,
  PREPARE_ENDPOINT
} from '../scripts/stage-uploads.mjs'

const MANIFEST = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'fixtures', 'manifest.json'))
)

describe('manifestEntry', () => {
  test('the committed manifest has all four sizes, as BNG Service template files', () => {
    for (const [label, parcels] of [
      ['normal', 80],
      ['medium', 800],
      ['large', 5000],
      ['xlarge', 12000]
    ]) {
      const entry = manifestEntry(MANIFEST, { label, parcels })
      assert.ok(entry, `${label} is in fixtures/manifest.json`)
      assert.match(entry.file, new RegExp(`^template-${label}\\.gpkg$`))
    }
  })

  test('a different parcel count is not the committed file', () => {
    assert.equal(manifestEntry(MANIFEST, { label: 'normal', parcels: 81 }), null)
  })
})

describe('PREPARE_ENDPOINT', () => {
  test('loads a file through the single-file upload endpoint', () => {
    // The post-intervention endpoint stores both of a template file's stages.
    assert.equal(PREPARE_ENDPOINT, '/post-intervention/validate')
  })
})

describe('formatRefusalMessage', () => {
  test('a pass is no refusal', () => {
    assert.equal(formatRefusalMessage({ valid: true, errors: [] }), null)
  })

  test('a refused upload names its codes and the fix', () => {
    const message = formatRefusalMessage({
      valid: false,
      errors: [{ code: 'TEMPLATE_VERSION_UNSUPPORTED' }, { code: 'TEMPLATE_VERSION_UNSUPPORTED' }]
    })
    assert.match(message, /\(TEMPLATE_VERSION_UNSUPPORTED\)/)
    assert.match(message, /npm run gen-fixtures/)
  })
})

describe('preflightFailureMessage', () => {
  const endpoint = PREPARE_ENDPOINT

  test('a 4xx with a JSON body explains the refusal', () => {
    // The format gate refuses with an error status, not a 200, so the verdict
    // arrives on the thrown error's body. This is the refusal the preflight
    // exists to explain rather than leave as a run of fast failures.
    const message = preflightFailureMessage(endpoint, 'normal', {
      status: 400,
      body: { valid: false, errors: [{ code: 'TEMPLATE_VERSION_UNSUPPORTED' }] },
      message: 'POST x -> 400'
    })
    assert.match(message, /TEMPLATE_VERSION_UNSUPPORTED/)
    assert.match(message, /npm run gen-fixtures/)
  })

  test('a 4xx whose body is not JSON is still explained', () => {
    // postJson records a non-JSON body as null, and the hint must survive it.
    const message = preflightFailureMessage(endpoint, 'normal', {
      status: 400,
      body: null,
      message: 'POST x -> 400: <html>bad gateway</html>'
    })
    assert.match(message, /npm run gen-fixtures/)
    assert.match(message, /no error code/)
  })

  test('a 5xx or a network error stays a plain preflight failure', () => {
    // Neither is a format verdict, so neither should be blamed on the fixtures.
    const serverError = preflightFailureMessage(endpoint, 'normal', {
      status: 503,
      body: { valid: false, errors: [{ code: 'TEMPLATE_VERSION_UNSUPPORTED' }] },
      message: 'POST x -> 503'
    })
    assert.match(serverError, /^preflight \/post-intervention\/validate of normal failed/)
    assert.doesNotMatch(serverError, /gen-fixtures/)

    const networkError = preflightFailureMessage(endpoint, 'normal', {
      message: 'fetch failed'
    })
    assert.match(networkError, /^preflight \/post-intervention\/validate of normal failed: fetch failed/)
    assert.doesNotMatch(networkError, /gen-fixtures/)
  })
})

describe('a failed fetch', () => {
  const networkError = () =>
    new TypeError('fetch failed', {
      cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' })
    })

  test('is reported with its cause, not as a bare "fetch failed"', () => {
    // The large post-intervention upload once failed to stage with nothing
    // more in the log than "fetch failed".
    assert.equal(
      describeError(networkError()),
      'fetch failed (UND_ERR_SOCKET other side closed)'
    )
    assert.equal(describeError(new Error('POST x -> 500: boom')), 'POST x -> 500: boom')
  })

  test('is retried only when the service never answered', () => {
    assert.equal(isNetworkError(networkError()), true)
    // An error status is the service's answer; retrying would hide it.
    assert.equal(isNetworkError(new Error('POST x -> 500: boom')), false)
    assert.equal(isNetworkError(new TypeError('x is not a function')), false)
  })
})

describe('parsePreparedSizes', () => {
  test('reads label:count pairs', () => {
    assert.deepEqual(parsePreparedSizes('normal:10,large:5'), [
      { label: 'normal', count: 10 },
      { label: 'large', count: 5 }
    ])
  })

  test('an empty spec asks for nothing rather than erroring', () => {
    // entrypoint.sh passes this on the command line whether or not any phase
    // needs a pool, so an empty string is the normal "no pools" case.
    assert.deepEqual(parsePreparedSizes(''), [])
    assert.deepEqual(parsePreparedSizes(undefined), [])
  })

  test('tolerates whitespace and trailing separators', () => {
    assert.deepEqual(parsePreparedSizes(' normal:2 , '), [
      { label: 'normal', count: 2 }
    ])
  })

  test('rejects a bad entry loudly instead of dropping it', () => {
    // A silently dropped entry leaves a phase with no pool and no explanation
    // anywhere — the failure mode this whole file exists to avoid.
    assert.throws(() => parsePreparedSizes('normal'), /bad count/)
    assert.throws(() => parsePreparedSizes('normal:0'), /bad count/)
    assert.throws(() => parsePreparedSizes('normal:-1'), /bad count/)
    assert.throws(() => parsePreparedSizes('normal:2.5'), /bad count/)
    assert.throws(() => parsePreparedSizes('Normal:2'), /bad label/)
    assert.throws(() => parsePreparedSizes('every day:2'), /bad label/)
  })
})

describe('editableHabitats', () => {
  const complete = {
    featureId: '11111111-1111-1111-1111-111111111111',
    ref: 'A1',
    broadType: 'Grassland',
    type: 'Other neutral grassland',
    condition: 'Moderate'
  }

  test('maps a feature to the shape the PUT sends', () => {
    // The route takes habitatType; the document stores it as `type`.
    assert.deepEqual(editableHabitats({ baseline: { habitats: [complete] } }), [
      {
        featureId: complete.featureId,
        broadType: 'Grassland',
        habitatType: 'Other neutral grassland',
        condition: 'Moderate'
      }
    ])
  })

  test('excludes a feature missing any attribute the edit writes back', () => {
    // The edit writes the feature's own values back — a missing one would send
    // a blank, which normalizeEdits turns into a null. That is a different edit
    // from the no-op this is meant to be, and it would drift the document over
    // a run rather than measuring the same write repeatedly.
    const habitats = [
      complete,
      { ...complete, featureId: 'b', condition: null },
      { ...complete, featureId: 'c', broadType: '' },
      { ...complete, featureId: 'd', type: undefined },
      { ...complete, featureId: undefined }
    ]
    const ids = editableHabitats({ baseline: { habitats } }).map((f) => f.featureId)
    assert.deepEqual(ids, [complete.featureId])
  })

  test('an empty or absent document yields nothing rather than throwing', () => {
    // A project whose baseline never validated has no habitats key at all, and
    // staging has to report "no pool" rather than crash the whole run.
    assert.deepEqual(editableHabitats(undefined), [])
    assert.deepEqual(editableHabitats({}), [])
    assert.deepEqual(editableHabitats({ baseline: {} }), [])
    assert.deepEqual(editableHabitats({ baseline: { habitats: [] } }), [])
  })

  test('only looks at the baseline, not the post-intervention document', () => {
    // The edit ladder PUTs to /projects/{id}/habitats/{featureId}, which is the
    // baseline route; a post-intervention feature would 404 there.
    const project = {
      baseline: { habitats: [complete] },
      postIntervention: { habitats: [{ ...complete, featureId: 'pi' }] }
    }
    const ids = editableHabitats(project).map((f) => f.featureId)
    assert.deepEqual(ids, [complete.featureId])
  })
})
