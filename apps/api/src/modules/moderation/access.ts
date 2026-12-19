import type { Response } from "express";
import type { DbTransaction, PrismaClient } from "../../db/client.ts";
import { HttpError } from "../../http/errors.ts";
import { parseId, signedIn } from "../posts/posts.ts";

export async function moderatorId(tx: DbTransaction, res: Response) {
  const id = await signedIn(tx, res);
  const rows = await tx.$queryRaw<unknown[]>`
 SELECT 1 FROM account WHERE id=${id}::uuid AND role='moderator' FOR SHARE`;
  if (!rows.length) throw new HttpError("FORBIDDEN");
  return id;
}

// MB-305 вызывает проверку до чтения S3 и повторно перед отправкой байтов.
export function getReviewImageContext(
  db: PrismaClient,
  res: Response,
  reportId: string,
) {
  return db.$transaction(async (tx) => {
    await moderatorId(tx, res);
    const id = parseId(reportId);
    const [image] = await tx.$queryRaw<{ objectKey: string; mime: string }[]>`
 SELECT p.object_key AS "objectKey",p.mime
 FROM report r JOIN post p ON p.id=r.post_id
 WHERE r.id=${id}::uuid AND r.decision IS NULL AND p.state <> 'deleted'`;
    if (!image) throw new HttpError("NOT_FOUND");
    return image;
  });
}
