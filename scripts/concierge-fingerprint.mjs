// Prints the fingerprint the concierge would report for the prompt in this
// checkout: the rules in prompt.ts plus the dossier in dossier.ts.
//
// Compare it with what the deployed function says:
//
//   npm run concierge:fingerprint
//   curl -si -X OPTIONS https://<ref>.supabase.co/functions/v1/concierge-turn | grep -i x-prompt-fingerprint
//
// Different values mean the function has not been deployed since the dossier
// or the rules last changed. Pass a URL to do the comparison here.
import { promptFingerprint } from '../supabase/functions/concierge-turn/prompt.ts'

const local = await promptFingerprint()
const url = process.argv[2]

if (!url) {
  console.log(local)
} else {
  const res = await fetch(url, { method: 'OPTIONS' })
  const live = res.headers.get('x-prompt-fingerprint')
  console.log(`this checkout  ${local}`)
  console.log(`deployed       ${live ?? '(no fingerprint header: deployed before it existed)'}`)
  if (live !== local) {
    console.error('The deployed function is not on this prompt. Deploy concierge-turn.')
    process.exit(1)
  }
  console.log('The deployed function is on this prompt.')
}
