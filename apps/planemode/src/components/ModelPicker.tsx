import { useState } from 'react'
import { asTier, findModels, needsF16 } from '../lib/catalogue'
import { customModels, lookUp, rememberCustom } from '../lib/custom'
import { fitsInFreeSpace, type SpaceVerdict } from '../lib/hardware'
import { OTHER_MODELS, modelById } from '../lib/models'
import { TIERS, formatBytes, type ModelTier } from '../lib/tiers'

/** How many of the other models are listed at once. The rest are a few more letters away. */
const SHOWN_AT_ONCE = 8

/**
 * Model choice, with the download size — and whether it will actually fit —
 * stated on every option before anything is committed to.
 *
 * Three groups. The standard models come first and are what the hardware
 * check recommends from. The abliterated ones are a group of their own, with
 * what the word means said once above them. Under those, closed until it is
 * asked for, is everything else, for the visitor who came with a model in
 * mind: every other model WebLLM can run, to be searched by name, and a field
 * for the address of any model on Hugging Face that one of those libraries
 * can run (see lib/custom.ts). Nothing outside the first group is ever
 * preselected or recommended.
 */
export function ModelPicker({
  value,
  recommended,
  cached,
  freeBytes,
  shaderF16,
  disabled,
  onChange,
}: {
  value: string
  recommended: string | null
  /** The models already fully on disk. Nothing to download, nothing to warn about. */
  cached: string[]
  freeBytes: number | null
  /** The GPU offers 16-bit floats, which a 16-bit build cannot run without. */
  shaderF16: boolean
  disabled?: boolean
  onChange: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  /** The models this browser has looked up by address, the latest first. */
  const [lookedUp, setLookedUp] = useState(() => customModels())
  const [address, setAddress] = useState('')
  /** What came of the last look-up: under way, or why it could not be used. */
  const [lookUpState, setLookUpState] = useState<{ asking: boolean; why: string | null }>({ asking: false, why: null })

  const lookUpAddress = async () => {
    if (!address.trim() || lookUpState.asking) return
    setLookUpState({ asking: true, why: null })
    const found = await lookUp(address)
    if (!found.ok) {
      setLookUpState({ asking: false, why: found.why })
      return
    }
    // Remembered at once: the choice has to outlive this screen, and a return
    // visit has to know what the model on disk is.
    rememberCustom(found.model)
    setLookedUp(customModels())
    setLookUpState({ asking: false, why: null })
    setAddress('')
    onChange(found.model.id)
  }

  const option = (tier: ModelTier) => {
    const onDisk = cached.includes(tier.id)
    const verdict: SpaceVerdict = onDisk ? 'fits' : fitsInFreeSpace(tier.approxBytes, freeBytes)
    const cannotRun = tier.needs === 'shader-f16' && !shaderF16

    return (
      <label
        key={tier.id}
        className={`picker__option${value === tier.id ? ' is-selected' : ''}${cannotRun ? ' is-unavailable' : ''}`}
      >
        <input
          type="radio"
          name="tier"
          value={tier.id}
          checked={value === tier.id}
          disabled={cannotRun}
          onChange={() => onChange(tier.id)}
        />
        <span className="picker__label">
          {tier.label}
          {onDisk ? (
            <span className="picker__flag picker__flag--cached">Already downloaded</span>
          ) : (
            recommended === tier.id && <span className="picker__flag">Recommended here</span>
          )}
        </span>

        <span className={`picker__size${verdict === 'too-small' ? ' picker__size--blocked' : ''}`}>
          {onDisk
            ? `${formatBytes(tier.approxBytes)} already on this device`
            : `${formatBytes(tier.approxBytes)} to download`}
        </span>

        <span className="picker__blurb">{tier.blurb}</span>

        {cannotRun && (
          <span className="picker__warning">
            A 16-bit build, and this GPU does not offer 16-bit floats. It cannot run here.
          </span>
        )}
        {!cannotRun && verdict === 'too-small' && (
          <span className="picker__warning">
            This browser says it has only {formatBytes(freeBytes ?? 0)} left for this site, so this
            download would run out of room before it finished.
          </span>
        )}
        {!cannotRun && verdict === 'tight' && (
          <span className="picker__warning">
            This will very nearly fill the space this browser allows — {formatBytes(freeBytes ?? 0)}{' '}
            free. It may fail near the end.
          </span>
        )}

        <code className="picker__id">{tier.modelId}</code>
      </label>
    )
  }

  const standard = TIERS.filter((tier) => !tier.abliterated)
  const abliterated = TIERS.filter((tier) => tier.abliterated)

  // The other models: what the search finds, with the one that is chosen
  // always in the list, so that a choice does not vanish as the search changes.
  // Those this GPU can run come before those it cannot, which are still listed so that it is clear why.
  const found = findModels(query)
    .filter((model) => OTHER_MODELS.includes(model))
    .sort((a, b) => Number(!shaderF16 && needsF16(a.quantization)) - Number(!shaderF16 && needsF16(b.quantization)))
  const elsewhere = !TIERS.some((tier) => tier.id === value)
  // A model that was looked up has its own place, under the address field.
  const chosen = elsewhere && !lookedUp.some((model) => model.id === value) ? modelById(value) : null
  const listed = found
    .filter((model) => model.id !== chosen?.id)
    .slice(0, chosen ? SHOWN_AT_ONCE - 1 : SHOWN_AT_ONCE)
    .map(asTier)
  const unlisted = found.length - listed.length - (chosen && found.some((model) => model.id === chosen.id) ? 1 : 0)

  return (
    <fieldset className="picker" disabled={disabled}>
      <legend>Choose a model</legend>
      {standard.map(option)}

      {abliterated.length > 0 && (
        <div className="picker__group" role="group" aria-labelledby="picker-abliterated">
          <p className="picker__group-name" id="picker-abliterated">
            Abliterated
          </p>
          <p className="picker__group-note">
            The same kind of model with its refusals taken out: the part of it that answers “I can’t
            help with that” was found in the weights and removed. It answers what the others
            decline. It knows no more than they do, and nothing checks what it says. These are
            other people’s builds, named on each.
          </p>
          {abliterated.map(option)}
        </div>
      )}

      <details className="picker__group picker__others" open={elsewhere || undefined}>
        <summary className="picker__group-name">Any other model</summary>
        <p className="picker__group-note">
          Every language model WebLLM can run, {OTHER_MODELS.length} of them, as their makers
          publish them. Nobody here has tried these on hardware like yours: go by the size of the
          download and by the graphics memory each says it wants. Many come in two builds. The
          16-bit one (q4f16) wants less graphics memory and is the quicker, and needs a GPU that
          offers 16-bit floats, which this one {shaderF16 ? 'does' : 'does not'}.
        </p>
        <label className="picker__search">
          <span>Search by name</span>
          <input
            type="search"
            value={query}
            placeholder="qwen 3b, phi, coder, q4f32…"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>

        {chosen && option(chosen)}
        {listed.map(option)}

        {found.length === 0 && <p className="picker__group-note">Nothing by that name. Try less of it.</p>}
        {unlisted > 0 && (
          <p className="picker__group-note">
            {unlisted} more {unlisted === 1 ? 'matches' : 'match'}. A few more letters will narrow it
            down.
          </p>
        )}

        <div className="picker__address">
          <label className="picker__search">
            <span>Or the address of one on Hugging Face</span>
            <input
              type="text"
              inputMode="url"
              value={address}
              placeholder="huggingface.co/owner/model-MLC"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              onChange={(event) => setAddress(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                void lookUpAddress()
              }}
            />
          </label>
          <button type="button" onClick={() => void lookUpAddress()} disabled={!address.trim() || lookUpState.asking}>
            {lookUpState.asking ? 'Asking Hugging Face…' : 'Look it up'}
          </button>
        </div>
        <p className="picker__group-note">
          Any model packed for WebLLM (its name usually ends in “-MLC”) that is made from one of
          the models above: a fine-tune of it, an abliteration of it. Looking one up asks Hugging
          Face what it is and how large. Nothing is downloaded until you choose to.
        </p>
        <p className="picker__warning" role="status">
          {lookUpState.why}
        </p>

        {lookedUp.map(option)}
      </details>
    </fieldset>
  )
}
