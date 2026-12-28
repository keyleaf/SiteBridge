import { z } from "zod";

export const shareInfoSchema = z
  .object({
    description: z.string().trim().max(500),
    history: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            publishedAt: z.number().int().nonnegative(),
            notes: z.string().trim().min(1).max(1000),
          })
          .strict(),
      )
      .max(10),
  })
  .strict();

export function publishInfo(
  previous,
  description = previous?.description ?? "",
  notes = "",
) {
  const history = previous?.history?.slice() ?? [];
  const text = z.string().trim().max(1000).parse(notes);
  if (text)
    history.unshift({
      id: crypto.randomUUID(),
      publishedAt: Date.now(),
      notes: text,
    });
  const info = shareInfoSchema.parse({
    description,
    history: history.slice(0, 10),
  });
  return info.description || info.history.length ? info : undefined;
}

export function unseenNotes(previous, current) {
  const seen = new Set(previous?.history.map((entry) => entry.id));
  return current?.history.filter((entry) => !seen.has(entry.id)) ?? [];
}
