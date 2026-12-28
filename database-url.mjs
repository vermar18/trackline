// Keep raw credentials separate from URL syntax. Never include credentials in errors.
export function databaseUrl(env = process.env) {
  if (!env.DATABASE_URL) throw new Error('Set DATABASE_URL to a MySQL connection URL.')
  let url
  try { url = new URL(env.DATABASE_URL) } catch {
    throw new Error('Invalid MySQL DATABASE_URL. URL-encode credentials or use DATABASE_PASSWORD with a valid URL.')
  }
  if (url.protocol !== 'mysql:' || !url.hostname || !url.username || url.hash) {
    throw new Error('Invalid MySQL DATABASE_URL. URL-encode credentials or use DATABASE_PASSWORD with a valid URL.')
  }
  if (env.DATABASE_PASSWORD !== undefined) {
    // Assign an already encoded component: URL setters do not encode every delimiter.
    url.password = encodeURIComponent(env.DATABASE_PASSWORD)
  }
  try {
    decodeURIComponent(url.username)
    decodeURIComponent(url.password)
  } catch {
    throw new Error('Invalid credential encoding in DATABASE_URL. Encode literal percent signs as %25 or use DATABASE_PASSWORD.')
  }
  return url.href
}
