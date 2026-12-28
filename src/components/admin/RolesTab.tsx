"use client";

import { useState } from "react";
import { Badge, Button, Checkbox, Input, Select } from "@/components/ui";
import { type OfficerRole, roleName, sortRoles } from "@/lib/officer-roles";
import { createClient } from "@/lib/supabase/client";
import type { RosterRow } from "./RosterTab";
import styles from "./admin.module.css";

type Draft = { title: string; reports_to: string; leads: boolean };

const draftOf = (r: OfficerRole): Draft => ({ title: r.title, reports_to: r.reports_to ?? "", leads: r.leads });

function RoleRow({
  role,
  roles,
  holders,
  canEdit,
  onSaved,
  onRemoved,
  onNotify,
}: {
  role: OfficerRole;
  roles: OfficerRole[];
  holders: string[];
  canEdit: boolean;
  onSaved: (role: OfficerRole) => void;
  onRemoved: (key: string) => void;
  onNotify: (t: { title: string; message: string }) => void;
}) {
  const [draft, setDraft] = useState<Draft>(draftOf(role));
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(role));

  const save = async () => {
    setBusy(true);
    const { error } = await createClient().rpc("save_officer_role", {
      p_key: role.key,
      p_title: draft.title,
      p_reports_to: draft.reports_to || null,
      p_leads: draft.leads,
    });
    setBusy(false);
    if (error) {
      onNotify({ title: "Couldn't save the role", message: error.message });
      return;
    }
    onSaved({ ...role, title: draft.title.trim(), reports_to: draft.reports_to || null, leads: draft.leads });
    onNotify({ title: "Role saved", message: "Forms and reviewers follow the role, so nothing else needs updating." });
  };

  const remove = async () => {
    setBusy(true);
    const { error } = await createClient().rpc("delete_officer_role", { p_key: role.key });
    setBusy(false);
    if (error) {
      onNotify({ title: "Couldn't remove the role", message: error.message });
      return;
    }
    onRemoved(role.key);
    onNotify({ title: "Role removed", message: `${role.title} is no longer a role.` });
  };

  return (
    <div className={styles.roleRow}>
      <div className={styles.roleHead}>
        <div>
          <div className={styles.roleName}>{roleName(role, roles)}</div>
          <div className={styles.roleHolders}>{holders.length ? holders.join(", ") : "Nobody holds this role"}</div>
        </div>
        {role.leads ? <Badge tone="accent">Leader</Badge> : null}
      </div>
      {canEdit ? (
        <div className={styles.roleFields}>
          <Input
            label="Title"
            value={draft.title}
            maxLength={60}
            onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
          />
          <Select
            label="Reports to"
            value={draft.reports_to}
            onChange={(e) => setDraft((d) => ({ ...d, reports_to: e.target.value }))}
            options={[
              { value: "", label: "Nobody" },
              ...sortRoles(roles)
                .filter((r) => r.key !== role.key)
                .map((r) => ({ value: r.key, label: roleName(r, roles) })),
            ]}
          />
          <Checkbox
            label="Leader access"
            description="Manages roles and leadership feedback, and is reviewed."
            checked={draft.leads}
            onChange={() => setDraft((d) => ({ ...d, leads: !d.leads }))}
          />
          <div className={styles.roleActions}>
            <Button size="sm" onClick={save} disabled={busy || !dirty || !draft.title.trim()}>
              Save
            </Button>
            {dirty ? (
              <Button size="sm" variant="ghost" onClick={() => setDraft(draftOf(role))} disabled={busy}>
                Undo
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              onClick={remove}
              disabled={busy || holders.length > 0}
              title={holders.length ? "Move everyone out of this role first" : undefined}
            >
              Remove role
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function RolesTab({
  roles,
  roster,
  canEdit,
  onRolesChange,
  onNotify,
}: {
  roles: OfficerRole[];
  roster: RosterRow[];
  canEdit: boolean;
  onRolesChange: (roles: OfficerRole[]) => void;
  onNotify: (t: { title: string; message: string }) => void;
}) {
  const [newTitle, setNewTitle] = useState("");
  const [newReportsTo, setNewReportsTo] = useState("");
  const [busy, setBusy] = useState(false);

  const add = async () => {
    setBusy(true);
    const title = newTitle.trim();
    const { data: key, error } = await createClient().rpc("save_officer_role", {
      p_key: null,
      p_title: title,
      p_reports_to: newReportsTo || null,
      p_leads: false,
    });
    setBusy(false);
    if (error || !key) {
      onNotify({ title: "Couldn't add the role", message: error?.message ?? "Try again." });
      return;
    }
    const sort = Math.max(0, ...roles.map((r) => r.sort)) + 1;
    onRolesChange([...roles, { key, title, reports_to: newReportsTo || null, leads: false, sort }]);
    setNewTitle("");
    setNewReportsTo("");
    onNotify({ title: "Role added", message: `Give someone the ${title} role from the Roster tab.` });
  };

  return (
    <div>
      <p className={styles.rolesIntro}>
        {canEdit
          ? "Rename, add or remove roles here, then choose who holds each one in the Roster tab. Leadership feedback follows the role itself, so renaming never changes who reviews whom."
          : "Only the President and Vice Presidents can change roles."}
      </p>
      <div className={styles.rolesList}>
        {sortRoles(roles).map((role) => (
          <RoleRow
            key={role.key}
            role={role}
            roles={roles}
            holders={roster.filter((m) => m.positionKey === role.key).map((m) => m.name)}
            canEdit={canEdit}
            onNotify={onNotify}
            onSaved={(saved) => onRolesChange(roles.map((r) => (r.key === saved.key ? saved : r)))}
            onRemoved={(key) =>
              onRolesChange(
                roles.filter((r) => r.key !== key).map((r) => (r.reports_to === key ? { ...r, reports_to: null } : r)),
              )
            }
          />
        ))}
      </div>
      {canEdit ? (
        <div className={styles.roleRow}>
          <div className={styles.roleName}>Add a role</div>
          <div className={styles.roleFields}>
            <Input label="Title" value={newTitle} maxLength={60} onChange={(e) => setNewTitle(e.target.value)} />
            <Select
              label="Reports to"
              value={newReportsTo}
              onChange={(e) => setNewReportsTo(e.target.value)}
              options={[
                { value: "", label: "Nobody" },
                ...sortRoles(roles).map((r) => ({ value: r.key, label: roleName(r, roles) })),
              ]}
            />
            <div className={styles.roleActions}>
              <Button size="sm" onClick={add} disabled={busy || !newTitle.trim()}>
                Add role
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
