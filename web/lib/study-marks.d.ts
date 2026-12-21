export type Excerpt = {
  quote: string
  markdown: string
  start: number
  prefix: string
  suffix: string
}
export function capture(root: Element, selection?: Selection): Excerpt | null
export function projection(root: Element): {
  text: string
  runs: { node: Node; start: number; end: number; formula: boolean }[]
}
export function paint(
  groups: [Element, (Excerpt & { style: string; id: string })[]][],
  focus?: string
): Range | null
