/** The fingerprint the catalogue is made with. src/lib/fingerprint.ts is held to it by its test. */
export function fingerprint(tensorCache: {
  records: Array<{ records: Array<{ name: string; dtype: string; shape: number[] }> }>
}): string
