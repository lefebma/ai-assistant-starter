export interface PrProofResult {
  ok: boolean
  problems: string[]
}
export function checkPrProof(body: string | null | undefined, labels: string[]): PrProofResult
export const REQUIRED_ITEMS: string[]
export const APPROVAL_LABEL: string
