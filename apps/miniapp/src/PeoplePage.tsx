import { useState } from "react";

import {
  createInvite,
  getInvites,
  type InviteRow,
  type LedgerPersonRow,
  leaveLedger,
  type NewInvite,
  removePerson,
  revokeInvite,
} from "./api";
import { personName } from "./entries";
import { dayKey, formatDateTime, formatDay } from "./format";
import { useSession } from "./ledger";
import { invalidate, useQuery } from "./store";
import { copyText, shareLink } from "./telegram";
import { AddRow, ConfirmButton, FieldError, Icon, Sheet, Stale, SubPage, showToast, useAction } from "./ui";

const SHARE_TEXT = "Приглашаю вести общий бюджет в mon22r. Ссылка работает один раз.";

/** Who keeps this ledger. The owner invites and removes; a member can see who is here and leave. */
export function PeoplePage({ onBack }: { onBack: () => void }) {
  const { ledger } = useSession();
  const owner = ledger.role === "owner";
  const here = ledger.people.filter((person) => person.active);
  const past = ledger.people.filter((person) => !person.active);
  const [removing, setRemoving] = useState<LedgerPersonRow | null>(null);
  const person = (item: LedgerPersonRow) => (
    <PersonRow
      key={item.telegramId}
      person={item}
      onOpen={owner && item.active && item.role === "member" ? () => setRemoving(item) : null}
    />
  );
  return (
    <SubPage title="Кто ведёт бюджет" onBack={onBack}>
      {here.length > 0 ? <div className="card rows">{here.map(person)}</div> : null}
      {owner ? <Invitations alone={here.length < 2} /> : <Leave />}
      {past.length > 0 ? (
        <details className="fold">
          <summary>
            Вели раньше · {past.length}
            <Icon name="forward" small />
          </summary>
          <div className="card rows">{past.map(person)}</div>
        </details>
      ) : null}
      {removing ? <RemoveSheet person={removing} onClose={() => setRemoving(null)} /> : null}
    </SubPage>
  );
}

function PersonRow({ person, onOpen }: { person: LedgerPersonRow; onOpen: (() => void) | null }) {
  const { ledger } = useSession();
  const self = person.telegramId === ledger.person.telegramId;
  const name = personName(ledger.people, person.telegramId, 0);
  const joined = person.joinedAt === null ? null : `с ${formatDay(dayKey(person.joinedAt, ledger.user.timeZone))}`;
  const hint = person.role === "owner" ? "владелец" : person.active ? joined : "записи остались";
  const content = (
    <>
      <span className="person">
        <span className="initial" aria-hidden="true">
          {name.slice(0, 1).toUpperCase()}
        </span>
        <span>
          <span className="row-title">{self ? `${name} (вы)` : name}</span>
          {hint === null ? null : <small className="row-hint">{hint}</small>}
        </span>
      </span>
      {onOpen === null ? null : (
        <span className="row-value">
          <Icon name="forward" small />
        </span>
      )}
    </>
  );
  if (onOpen === null) return <div className="row">{content}</div>;
  return (
    <button type="button" className="row" onClick={onOpen}>
      {content}
    </button>
  );
}

function RemoveSheet({ person, onClose }: { person: LedgerPersonRow; onClose: () => void }) {
  const { ledger, change } = useSession();
  const action = useAction();
  const name = personName(ledger.people, person.telegramId, 0);

  async function remove() {
    const removed = await action.run(async () => {
      await removePerson(person.telegramId);
      change((current) => ({
        ...current,
        people: current.people.map((item) =>
          item.telegramId === person.telegramId ? { ...item, active: false } : item,
        ),
      }));
    }, "Не удалось убрать участника.");
    if (!removed) return;
    onClose();
    showToast(`${name} больше не ведёт бюджет`);
  }

  return (
    <Sheet title={name} onClose={onClose}>
      <p className="sheet-text">Если убрать участника, доступ закроется сразу. Сделанные им записи останутся.</p>
      <FieldError text={action.error} />
      <ConfirmButton
        label="Убрать из бюджета"
        confirmLabel="Да, закрыть доступ"
        disabled={action.busy}
        onConfirm={() => void remove()}
      />
    </Sheet>
  );
}

/** Invitations that are still open, and a new one. The link itself is shown once: the server does not keep it. */
function Invitations({ alone }: { alone: boolean }) {
  const { ledger } = useSession();
  const query = useQuery("invites", getInvites, "Не удалось загрузить приглашения.");
  const [created, setCreated] = useState<NewInvite | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const action = useAction();
  const invites = query.data ?? [];
  const open = invites.find((invite) => invite.id === openId) ?? null;

  async function invite() {
    await action.run(async () => setCreated(await createInvite()), "Не удалось создать приглашение.");
    invalidate("invites");
  }

  return (
    <div>
      {query.error === null ? null : <Stale error={query.error} onRetry={query.reload} />}
      <div className="card rows">
        {invites.map((item) => (
          <button key={item.id} type="button" className="row" onClick={() => setOpenId(item.id)}>
            <span>
              <span className="row-title">Приглашение</span>
              <small className="row-hint">ждёт до {formatDateTime(item.expiresAt, ledger.user.timeZone)}</small>
            </span>
            <span className="row-value">
              <Icon name="forward" small />
            </span>
          </button>
        ))}
        {ledger.canInvite ? (
          <AddRow label="Пригласить человека" disabled={action.busy} onClick={() => void invite()} />
        ) : null}
      </div>
      <FieldError text={action.error} />
      <p className="section-note">
        {ledger.canInvite
          ? alone
            ? "Сейчас бюджет видите только вы. Приглашённый увидит все записи, счета и планы и сможет добавлять свои."
            : "Все видят весь бюджет и могут добавлять и править записи."
          : "Бот ещё запускается. Пригласить можно будет через минуту."}
      </p>
      {created === null ? null : <InviteSheet invite={created} onClose={() => setCreated(null)} />}
      {open === null ? null : <OpenInviteSheet invite={open} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function InviteSheet({ invite, onClose }: { invite: NewInvite; onClose: () => void }) {
  const { ledger } = useSession();
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <Sheet
      title="Приглашение готово"
      onClose={onClose}
      footer={
        <div className="stack tight">
          <button type="button" className="button" onClick={() => shareLink(invite.link, SHARE_TEXT)}>
            Отправить в Telegram
          </button>
          <button type="button" className="button secondary" onClick={() => void copyText(invite.link).then(setCopied)}>
            {copied === true ? "Скопировано" : "Скопировать ссылку"}
          </button>
        </div>
      }
    >
      <p className="sheet-text">
        Отправьте ссылку тому, с кем хотите вести бюджет. Она работает один раз, до{" "}
        {formatDateTime(invite.expiresAt, ledger.user.timeZone)}, и больше здесь не появится.
      </p>
      <p className="invite-link">{invite.link}</p>
      {copied === false ? <p className="field-hint">Не удалось скопировать. Выделите ссылку и скопируйте её.</p> : null}
      <RevokeButton id={invite.id} onClose={onClose} />
    </Sheet>
  );
}

function OpenInviteSheet({ invite, onClose }: { invite: InviteRow; onClose: () => void }) {
  const { ledger } = useSession();
  const { timeZone } = ledger.user;
  return (
    <Sheet title="Приглашение" onClose={onClose}>
      <p className="sheet-text">
        Создано {formatDateTime(invite.createdAt, timeZone)}, действует до {formatDateTime(invite.expiresAt, timeZone)}.
        Ссылка показывается только при создании. Если она потерялась, отзовите приглашение и создайте новое.
      </p>
      <RevokeButton id={invite.id} onClose={onClose} />
    </Sheet>
  );
}

function RevokeButton({ id, onClose }: { id: string; onClose: () => void }) {
  const action = useAction();
  async function revoke() {
    const done = await action.run(() => revokeInvite(id), "Не удалось отозвать приглашение.");
    invalidate("invites");
    if (!done) return;
    onClose();
    showToast("Приглашение отозвано");
  }
  return (
    <>
      <FieldError text={action.error} />
      <ConfirmButton
        label="Отозвать приглашение"
        confirmLabel="Отозвать, ссылка перестанет работать"
        disabled={action.busy}
        onConfirm={() => void revoke()}
      />
    </>
  );
}

function Leave() {
  const { left } = useSession();
  const action = useAction();
  async function leave() {
    if (await action.run(leaveLedger, "Не удалось выйти.")) left();
  }
  return (
    <div>
      <FieldError text={action.error} />
      <ConfirmButton
        label="Выйти из общего бюджета"
        confirmLabel="Выйти, записи останутся"
        disabled={action.busy}
        onConfirm={() => void leave()}
      />
      <p className="section-note">
        Ваши записи останутся в этом бюджете. Вернуться можно по новому приглашению от владельца.
      </p>
    </div>
  );
}
