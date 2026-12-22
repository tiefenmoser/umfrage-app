import { sql } from "@k2b/cloud";
import { authorizedId, err, fail, ok, type Result } from "@k2b/cloud/server";
import { decryptSecret, encryptSecret, logger } from "@k2b/cloud/services";
import type { ShareLink } from "../contracts";
import { formRepository } from "../data/forms";
import { linkRepository, type StoredLink } from "../data/links";
import { actorUserId, transactionPermissions, type FormContext } from "./context";
import { formErrors } from "./errors";
import { formRule } from "./rules";
import { fillPath, hashShareToken, newShareToken } from "./tokens";

const log = logger("forms:links");

const toShareLink = async (link: StoredLink): Promise<ShareLink> => {
  const token = await decryptSecret<string>(link.tokenEncrypted);
  return { token, path: fillPath(token), createdAt: link.createdAt };
};

/** The form's active share link; editors may show and copy it. */
export const get = async (input: { id: string; ctx: FormContext }): Promise<Result<{ link: ShareLink | null }>> => {
  try {
    const allowed = await input.ctx.permissions.require(formRule, input.id, "write");
    if (!allowed.ok) return allowed;
    const link = await linkRepository.active(authorizedId(allowed.data, formRule, "write"));
    return ok({ link: link ? await toShareLink(link) : null });
  } catch (error) {
    log.error("Could not read share link", { formId: input.id, error: error instanceof Error ? error.message : String(error) });
    return fail(err.internal("Share link could not be read"));
  }
};

/** Revokes the current link and issues a new one: whoever had the old link can no longer open the form. */
export const rotate = async (input: { id: string; ctx: FormContext }): Promise<Result<{ link: ShareLink }>> => {
  try {
    const link = await sql.begin(async (tx): Promise<Result<StoredLink>> => {
      if (!(await formRepository.lock(input.id, tx))) return fail(err.notFound("Form"));
      const allowed = await transactionPermissions(input.ctx, tx).require(formRule, input.id, "admin");
      if (!allowed.ok) return allowed;
      const id = authorizedId(allowed.data, formRule, "admin");
      const form = await formRepository.get(id, tx);
      if (!form) return fail(err.notFound("Form"));
      if (form.publishedVersion === null) return fail(formErrors.wrongStatus());
      await linkRepository.revokeActive(id, tx);
      const token = newShareToken();
      return ok(
        await linkRepository.insert(
          { formId: id, tokenHash: hashShareToken(token), tokenEncrypted: await encryptSecret(token), createdBy: actorUserId(input.ctx) },
          tx,
        ),
      );
    });
    if (!link.ok) return link;
    return ok({ link: await toShareLink(link.data) });
  } catch (error) {
    log.error("Could not rotate share link", { formId: input.id, error: error instanceof Error ? error.message : String(error) });
    return fail(err.internal("Share link could not be renewed"));
  }
};

export const linksService = { get, rotate };
