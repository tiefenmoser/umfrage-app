import { createHash, randomBytes } from "node:crypto";
import { SHARE_PREFIX } from "../config";
import { ShareTokenSchema } from "../contracts";

/** 32 random bytes as base64url: 43 characters, never guessed. */
export const newShareToken = (): string => randomBytes(32).toString("base64url");

/** Links are found by this hash; the token itself is stored only encrypted. */
export const hashShareToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export const fillPath = (token: string): string => `${SHARE_PREFIX}/${token}`;

/** Only a token of the issued shape is looked up; any other value opens nothing, as an unknown one does. */
export const isShareToken = (value: string): boolean => ShareTokenSchema.safeParse(value).success;
