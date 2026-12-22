import { listAccounts, type Mon22rDb } from "@mon22r/db";
import { LedgerError } from "@mon22r/domain";
import { type Context, InlineKeyboard } from "grammy";

import { action, callbackData } from "./callbacks.js";
import { redraw, say, show } from "./chat.js";
import { buttons, text, toast } from "./copy.js";
import { clip } from "./format.js";
import {
  assignPreviewAccount,
  commitStoredPreview,
  discardStoredPreview,
  previewUpload,
  savePendingProfile,
  type UploadResult,
} from "./imports.js";
import { errorFields, type Logger } from "./log.js";
import type { Actor, View } from "./view.js";

const FILE_LIMIT = 1_500_000;
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** Bank statements in the chat: a file, its preview, and the buttons that write it or drop it. */
export function createStatements(input: {
  readonly db: Mon22rDb;
  readonly log: Logger;
  readonly download: (filePath: string) => Promise<Uint8Array>;
  readonly appKeyboard: InlineKeyboard | undefined;
}) {
  const { db, log, download, appKeyboard } = input;

  return {
    async upload(ctx: Context, actor: Actor): Promise<void> {
      const document = ctx.message?.document;
      if (document === undefined) return;
      if ((document.file_size ?? 0) > FILE_LIMIT) {
        await say(ctx, text.fileTooBig);
        return;
      }
      try {
        const remote = await ctx.getFile();
        if (remote.file_path === undefined) {
          await say(ctx, text.fileUnreadable);
          return;
        }
        const bytes = await download(remote.file_path);
        if (bytes.byteLength > FILE_LIMIT) {
          await say(ctx, text.fileTooBig);
          return;
        }
        if (!isCsvDocument(document.file_name, document.mime_type, bytes)) {
          await say(ctx, text.needCsv);
          return;
        }
        const csv = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        await show(ctx, statementView(previewUpload(db, actor.user, csv, { actorId: actor.telegramId })));
      } catch (error) {
        log.error("import upload failed", { updateId: ctx.update.update_id, ...errorFields(error) });
        await say(ctx, text.fileUnreadable);
      }
    },

    /** The one line that explains an unknown file format. */
    async describe(ctx: Context, actor: Actor, message: string): Promise<void> {
      const saved = savePendingProfile(db, actor.user, message, actor.telegramId);
      const replies = {
        saved: text.profileSaved,
        missing: text.fileFirst,
        columns: text.columnsMissing,
        bad: text.profileBad,
      };
      await say(ctx, replies[saved]);
    },

    /** Returns how many entries were written and where, for telling the others, or a short answer to the press. */
    async commit(
      ctx: Context,
      actor: Actor,
      previewId: string,
    ): Promise<{ readonly created: number; readonly account: string } | string | undefined> {
      try {
        const result = commitStoredPreview(db, actor.user, previewId, actor.telegramId);
        if (result.created === 0) {
          await redraw(ctx, { text: text.nothingNew });
          return undefined;
        }
        const account = listAccounts(db, actor.user.id).find((item) => item.id === result.accountId)?.name ?? "счёт";
        // The next thing to do with imported lines is to sort them into categories, which the app does best.
        await redraw(ctx, { text: text.importDone(result.created, account), keyboard: appKeyboard });
        return { created: result.created, account };
      } catch (error) {
        if (!(error instanceof LedgerError)) throw error;
        // A second press finds the statement written already, and the message says so.
        return toast.importGone;
      }
    },

    async cancel(ctx: Context, actor: Actor, previewId: string): Promise<string | undefined> {
      if (!discardStoredPreview(db, actor.user, previewId)) return toast.importGone;
      await redraw(ctx, { text: text.importCancelled });
      return undefined;
    },

    async chooseAccount(ctx: Context, actor: Actor, previewId: string, accountId: string): Promise<string | undefined> {
      let assigned: UploadResult;
      try {
        assigned = assignPreviewAccount(db, actor.user, previewId, accountId);
      } catch (error) {
        // The preview was written or dropped, or the account was archived, after the buttons were drawn.
        if (error instanceof LedgerError) return toast.importGone;
        throw error;
      }
      await redraw(ctx, statementView(assigned));
      return undefined;
    },
  };
}

/** What to say about an uploaded statement, and the buttons that move it forward or drop it. */
function statementView(result: UploadResult): View {
  switch (result.type) {
    case "mapping_required":
      return { text: text.mappingNeeded(result.headers) };
    case "empty":
      return { text: text.importEmpty };
    case "counts":
      return { text: `${text.importCounts(result.counts)}\n${text.nothingNew}` };
    case "choose_account": {
      const keyboard = new InlineKeyboard();
      for (const account of result.accounts) {
        const data = callbackData(action.importAccount, [result.previewId, account.id]);
        if (data !== null) keyboard.text(clip(account.name, 32), data).row();
      }
      const cancel = callbackData(action.cancelImport, [result.previewId]);
      if (cancel !== null) keyboard.text(buttons.cancel, cancel);
      return { text: `${text.importTitle}\n${text.importCounts(result.counts)}\n\n${text.accountChoice}`, keyboard };
    }
    case "ready": {
      const preview = text.importPreview(result.counts, result.account.name);
      const commit = result.counts.new > 0 ? callbackData(action.commitImport, [result.previewId]) : null;
      if (commit === null) return { text: `${preview}\n${text.nothingNew}` };
      const keyboard = new InlineKeyboard().text(buttons.commit, commit);
      const cancel = callbackData(action.cancelImport, [result.previewId]);
      if (cancel !== null) keyboard.text(buttons.cancel, cancel);
      return { text: preview, keyboard };
    }
    case "currency_mismatch":
      return { text: text.currencyMismatch(result.accountName, result.accountCurrency, result.fileCurrency) };
    case "no_account":
      return { text: text.noAccount(result.currency) };
    case "mixed_currency":
      return { text: text.mixedCurrency };
  }
}

function isCsvDocument(fileName: string | undefined, mime: string | undefined, bytes: Uint8Array): boolean {
  const sample = Math.min(bytes.length, 1000);
  for (let index = 0; index < sample; index += 1) {
    if (bytes[index] === 0) return false;
  }
  const name = fileName?.toLowerCase() ?? "";
  if (name.endsWith(".xlsx") || name.endsWith(".xls") || name.endsWith(".pdf") || name.endsWith(".ofx")) return false;
  if (name.endsWith(".csv") || name.endsWith(".txt")) return true;
  if (mime !== undefined && (mime.includes("csv") || mime.startsWith("text/"))) return true;
  return !name.includes(".");
}

export async function downloadTelegramFile(apiRoot: string, token: string, filePath: string): Promise<Uint8Array> {
  const response = await fetch(`${apiRoot}/file/bot${token}/${filePath}`, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`File download failed with status ${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > FILE_LIMIT) throw new Error("File is larger than the import limit");
  return new Uint8Array(await response.arrayBuffer());
}
