import { z } from "zod";
import type { Context } from "../domain.js";

export const text = (max = 8000) => z.string().trim().min(1).max(max);
export const handle = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export const model = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$/);
export const id = z.int().positive();
export const ref = { task: id, revision: id };
export const metadata = z
  .record(z.string().min(1).max(100), z.json())
  .refine((v) => JSON.stringify(v).length <= 16000, "Metadata exceeds 16k");
export const page = {
  after: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(100).default(50),
};
export type Access = "coordinator" | "worker" | "everyone" | "critic";
export function tool<S extends z.ZodRawShape, R>(
  description: string,
  shape: S,
  access: Access,
  fn: (ctx: Context, args: z.output<z.ZodObject<S>>) => R,
  readOnly = false,
) {
  const schema = z.strictObject(shape);
  return {
    description,
    schema,
    access,
    readOnly,
    run: (ctx: Context, args: unknown) => fn(ctx, schema.parse(args)),
  };
}
export function allowed(role: string, access: Access) {
  return (
    access === "everyone" ||
    (role === access && access !== "worker") ||
    (access === "worker" && role !== "critic")
  );
}
