import { mkdir, readFile, writeFile } from "node:fs/promises";

const shell = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
if (!shell.includes('<div id="root">')) {
  throw new Error("Cannot package product documents without the built storefront shell");
}

const generated = new URL("./generated/", import.meta.url);
await mkdir(generated, { recursive: true });
await writeFile(new URL("product-shell.mjs", generated), `export default ${JSON.stringify(shell)};\n`);
