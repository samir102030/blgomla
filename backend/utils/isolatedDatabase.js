export function isIsolatedDatabase(name) {
  return /^belgmla_(?:staging|rc1|test)(?:_[a-z0-9]+)*$/.test(name ?? "") &&
    process.env.VERCEL_ENV !== "production";
}
