import { fitsInFreeSpace, type SpaceVerdict } from '../lib/hardware'
import { TIERS, formatBytes, type ModelTier, type TierId } from '../lib/tiers'

/**
 * Model choice, with the download size — and whether it will actually fit —
 * stated on every option before anything is committed to.
 *
 * The abliterated models are a group of their own under the standard ones,
 * with what the word means said once above them. They are a choice a visitor
 * makes knowing what it is, so they are never the one preselected and never
 * the one recommended.
 */
export function ModelPicker({
  value,
  recommended,
  cached,
  freeBytes,
  disabled,
  onChange,
}: {
  value: TierId
  recommended: TierId | null
  /** Tiers already fully on disk. Nothing to download, nothing to warn about. */
  cached: TierId[]
  freeBytes: number | null
  disabled?: boolean
  onChange: (id: TierId) => void
}) {
  const option = (tier: ModelTier) => {
    const onDisk = cached.includes(tier.id)
    const verdict: SpaceVerdict = onDisk ? 'fits' : fitsInFreeSpace(tier.approxBytes, freeBytes)

    return (
      <label key={tier.id} className={`picker__option${value === tier.id ? ' is-selected' : ''}`}>
        <input
          type="radio"
          name="tier"
          value={tier.id}
          checked={value === tier.id}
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

        {verdict === 'too-small' && (
          <span className="picker__warning">
            This browser says it has only {formatBytes(freeBytes ?? 0)} left for this site, so this
            download would run out of room before it finished.
          </span>
        )}
        {verdict === 'tight' && (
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
    </fieldset>
  )
}
