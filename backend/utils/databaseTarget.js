import mongoose from "mongoose";

function misconfigured() {
  return Object.assign(new Error("Database configuration is missing or not isolated"), { code: "MONGO_CONFIG_MISSING" });
}

export function databaseTarget(env = process.env) {
  const staging = env.BELGMLA_DEPLOYMENT_ENV === "staging";
  if (env.VERCEL_ENV === "preview" || staging) {
    const name = env.BELGMLA_STAGING_DB_NAME;
    const uri = env.STAGING_MONGO_URI;
    if (!staging || !uri || !/^belgmla_staging(?:_[a-z0-9]+)*$/.test(name ?? "")) throw misconfigured();
    try {
      const client = new mongoose.mongo.MongoClient(uri);
      if (client.options.dbName !== name) throw misconfigured();
    } catch {
      throw misconfigured();
    }
    return { uri, dbName: name };
  }
  const uri = env.MONGO_URI || env.MONGODB_URI;
  if (!uri) throw misconfigured();
  return { uri };
}
