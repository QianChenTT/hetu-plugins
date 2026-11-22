// A tool's arguments as one table, from which come both the JSON Schema tools/list shows and the check on each call,
// so the two can't differ
export type Param =
  | { type: 'string', description: string, optional?: true, minLength?: 1 }
  | { type: 'integer', description: string, optional?: true, minimum: number, maximum?: number }
  | { type: 'array', description: string, optional?: true, items: { type: 'string', enum?: readonly string[] }, minItems: number, maxItems: number }
export type Params = Readonly<Record<string, Param>>
export type Args = Record<string, string | number | string[] | undefined>

export function inputSchema(params: Params): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  for (const [name, { optional: _, ...shown }] of Object.entries(params)) properties[name] = shown
  const required = Object.keys(params).filter(name => params[name].optional !== true)
  return { type: 'object', properties, required, additionalProperties: false }
}

// The arguments a call gave, or the first problem in words an agent can act on
export function checked(params: Params, given: Record<string, unknown>): { args: Args } | { problem: string } {
  const unknown = Object.keys(given).find(name => !Object.hasOwn(params, name))
  if (unknown !== undefined) return { problem: `unknown argument ${JSON.stringify(unknown)}` }
  const args: Args = {}
  for (const [name, param] of Object.entries(params)) {
    const value = given[name]
    if (value === undefined && param.optional === true) continue
    if (value === undefined) return { problem: `${name} is required` }
    if (param.type === 'string' && typeof value !== 'string') return { problem: `${name} must be a string` }
    if (param.type === 'string' && param.minLength === 1 && value === '') return { problem: `${name} must not be empty` }
    // Any whole number, past a safe integer too, so a tool may cut one with no maximum to its own
    if (param.type === 'integer' && !(Number.isInteger(value) && (value as number) >= param.minimum && (value as number) <= (param.maximum ?? Infinity))) {
      return { problem: `${name} must be an integer ${param.maximum === undefined ? `of ${param.minimum} or more` : `from ${param.minimum} to ${param.maximum}`}` }
    }
    if (param.type === 'array' && !listOf(param, value)) {
      return { problem: `${name} must be a list of ${param.minItems} to ${param.maxItems} ${param.items.enum === undefined ? 'texts' : `of ${param.items.enum.join(', ')}`}` }
    }
    args[name] = value as string | number | string[]
  }
  return { args }
}

function listOf(param: Extract<Param, { type: 'array' }>, value: unknown): boolean {
  if (!Array.isArray(value) || value.length < param.minItems || value.length > param.maxItems) return false
  return value.every(item => typeof item === 'string' && (param.items.enum === undefined || param.items.enum.includes(item)))
}
