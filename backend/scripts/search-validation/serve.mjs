import express from "express";
import mongoose from "mongoose";

const name = process.env.BELGMLA_VALIDATION_DB;
if (!/^belgmla_staging_[a-z0-9_]+$/.test(name ?? "")) throw new Error("An isolated staging database is required");
const uri = `mongodb://127.0.0.1:27039/${name}?directConnection=true`;
await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 20 });
if (mongoose.connection.db.databaseName !== name) throw new Error("Database isolation verification failed");
const { getStorefrontProducts, getSearchSuggestions } = await import("../../controllers/product.controller.js");
const app = express();
app.get("/health", async (_req, res) => {
  const hello = await mongoose.connection.db.command({ hello: 1 });
  res.status(hello.isWritablePrimary ? 200 : 503).json({
    ready: Boolean(hello.isWritablePrimary), database: name, profile: "loopback-controller-validation",
  });
});
app.get("/api/products/storefront", getStorefrontProducts);
app.get("/api/products/search-suggestions", getSearchSuggestions);
const server = app.listen(Number(process.env.BELGMLA_VALIDATION_PORT || 5100), "127.0.0.1");
server.on("listening", () => console.log(server.address()));
