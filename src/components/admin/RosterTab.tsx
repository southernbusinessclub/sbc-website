"use client";

import { useState, type Dispatch, type SetStateAction } from "react";
import { Badge, Button, Input, Select, Switch } from "@/components/ui";
import { type OfficerRole, roleName, sortRoles } from "@/lib/officer-roles";
import { CURRENT_SCHOOL_YEAR } from "@/lib/school-year";
import { createClient } from "@/lib/supabase/client";
import styles from "./admin.module.css";

export interface RosterRow {
  id: string;
  name: string;
  email: string;
  standing: string | null;
  major: string | null;
  memberSince: string;
  positionKey: string | null;
  /** The role's current title, looked up from positionKey. */
  officerRole: string | null;
  duesPaid: boolean;
  eventsCount: number;
}

const FILTERS = ["Everyone", "Dues unpaid", "Dues paid", "Officers"] as const;

function OfficerRoleCell({
  member,
  isSelf,
  roles,
  canChange,
  onSaved,
  onNotify,
}: {
  member: RosterRow;
  isSelf: boolean;
  roles: OfficerRole[];
  canChange: boolean;
  onSaved: (positionKey: string | null) => void;
  onNotify: (t: { title: string; message: string }) => void;
}) {
  const [value, setValue] = useState(member.positionKey ?? "");
  const [saving, setSaving] = useState(false);

  // Only the President and Vice Presidents can change who holds a role
  // (enforced in the database too); everyone else sees it read-only.
  if (!canChange) {
    return <span className={styles.tdMuted}>{member.officerRole ?? "Not an officer"}</span>;
  }

  const nameOf = (key: string) => {
    const role = roles.find((r) => r.key === key);
    return role ? roleName(role, roles) : "that role";
  };

  const save = async (raw: string) => {
    const next = raw || null;
    if (next === (member.positionKey ?? null)) return;
    if (isSelf && next === null) {
      setValue(member.positionKey ?? "");
      onNotify({
        title: "Can't remove your own access",
        message: "Have another officer do it, or edit it directly in Supabase, so you don't lock yourself out.",
      });
      return;
    }
    setSaving(true);
    const supabase = createClient();
    const { error } = await supabase.from("members").update({ position_key: next }).eq("id", member.id);
    setSaving(false);
    if (error) {
      setValue(member.positionKey ?? "");
      onNotify({ title: "Couldn't update officer role", message: error.message });
      return;
    }
    onSaved(next);
    onNotify({
      title: next ? "Officer role set" : "Officer role removed",
      message: next ? `${member.name} is now ${nameOf(next)}.` : `${member.name} is no longer an officer.`,
    });
  };

  return (
    <Select
      aria-label={`Position for ${member.name}`}
      value={value}
      disabled={saving}
      options={[
        { value: "", label: "Not an officer" },
        ...sortRoles(roles).map((r) => ({ value: r.key, label: roleName(r, roles) })),
      ]}
      onChange={(e) => {
        setValue(e.target.value);
        void save(e.target.value);
      }}
    />
  );
}

function MemberSinceCell({
  member,
  onSaved,
  onNotify,
}: {
  member: RosterRow;
  onSaved: (memberSince: string) => void;
  onNotify: (t: { title: string; message: string }) => void;
}) {
  const [value, setValue] = useState(member.memberSince);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const next = value.trim();
    if (!next || next === member.memberSince) {
      setValue(member.memberSince);
      return;
    }
    setSaving(true);
    const supabase = createClient();
    const { error } = await supabase.from("members").update({ member_since: next }).eq("id", member.id);
    setSaving(false);
    if (error) {
      setValue(member.memberSince);
      onNotify({ title: "Couldn't update member since", message: error.message });
      return;
    }
    onSaved(next);
    onNotify({ title: "Updated", message: `${member.name} now shows as a member since ${next}.` });
  };

  return (
    <Input
      value={value}
      disabled={saving}
      onChange={(e) => setValue(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      style={{ maxWidth: 90 }}
    />
  );
}

function toCsv(rows: RosterRow[]): string {
  const header = ["Name", "Email", "Standing", "Major", "Member since", "Officer role", "Dues paid", "Events"];
  const lines = rows.map((r) =>
    [
      r.name,
      r.email,
      r.standing ?? "",
      r.major ?? "",
      r.memberSince,
      r.officerRole ?? "",
      r.officerRole ? "Exempt" : r.duesPaid ? "Yes" : "No",
      r.eventsCount,
    ]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
      .join(","),
  );
  return [header.join(","), ...lines].join("\n");
}

export function RosterTab({
  officerId,
  rows,
  setRows: setRoster,
  roles,
  canChangePositions,
  onNotify,
}: {
  officerId: string;
  rows: RosterRow[];
  setRows: Dispatch<SetStateAction<RosterRow[]>>;
  roles: OfficerRole[];
  canChangePositions: boolean;
  onNotify: (t: { title: string; message: string }) => void;
}) {
  // Titles come from the role, so a rename in the Roles tab shows here at once.
  const roster = rows.map((r) => ({
    ...r,
    officerRole: r.positionKey ? (roles.find((role) => role.key === r.positionKey)?.title ?? null) : null,
  }));
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("Everyone");

  const shown = roster.filter((m) => {
    const hit = `${m.name}${m.email}${m.major ?? ""}`.toLowerCase().includes(q.toLowerCase());
    const owesDues = !m.officerRole && !m.duesPaid;
    const pass =
      filter === "Everyone"
        ? true
        : filter === "Dues unpaid"
          ? owesDues
          : filter === "Dues paid"
            ? !m.officerRole && m.duesPaid
            : Boolean(m.officerRole);
    return hit && pass;
  });

  // Officers don't pay dues, so they're excluded from both counts below.
  const payingMembers = roster.filter((m) => !m.officerRole);
  const unpaid = payingMembers.filter((m) => !m.duesPaid).length;

  const toggleDues = async (member: RosterRow) => {
    const next = !member.duesPaid;
    setRoster((r) => r.map((m) => (m.id === member.id ? { ...m, duesPaid: next } : m)));
    const supabase = createClient();
    await supabase.from("dues").upsert(
      {
        member_id: member.id,
        school_year: CURRENT_SCHOOL_YEAR,
        paid: next,
        recorded_by: officerId,
        recorded_at: new Date().toISOString(),
      },
      { onConflict: "member_id,school_year" },
    );
    onNotify({
      title: next ? "Dues recorded" : "Marked unpaid",
      message: `${member.name}${next ? " is paid up for the year." : " now shows as owing $10."}`,
    });
  };

  const exportCsv = () => {
    const blob = new Blob([toCsv(shown)], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "roster.csv";
    a.click();
    URL.revokeObjectURL(url);
    onNotify({ title: "Export started", message: "A CSV of the current view is on its way to your downloads." });
  };

  return (
    <div>
      <div className={styles.statsGrid}>
        <div>
          <div className={styles.statLabel}>On the roster</div>
          <div className={styles.statValue}>{roster.length}</div>
          <div className={styles.statNote}>Members with an account</div>
        </div>
        <div>
          <div className={styles.statLabel}>Dues unpaid</div>
          <div className={styles.statValue}>{unpaid}</div>
          <div className={styles.statNote}>Cash to Sarah, then flip the switch</div>
        </div>
        <div>
          <div className={styles.statLabel}>Collected</div>
          <div className={styles.statValue}>${(payingMembers.length - unpaid) * 10}</div>
          <div className={styles.statNote}>At $10 a head, this year</div>
        </div>
      </div>

      <div className={styles.toolbar}>
        <Input
          label="Search the roster"
          icon="search"
          placeholder="Name, email, or major"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          wrapStyle={{ flex: "1 1 260px" }}
        />
        <Select
          label="Show"
          options={[...FILTERS]}
          value={filter}
          onChange={(e) => setFilter(e.target.value as (typeof FILTERS)[number])}
          wrapStyle={{ flex: "0 0 200px" }}
        />
        <Button variant="outline" onClick={exportCsv}>
          Export CSV
        </Button>
      </div>

      <div style={{ overflowX: "auto" }}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th className={styles.th}>Member</th>
              <th className={styles.th}>Standing</th>
              <th className={styles.th}>Member since</th>
              <th className={styles.th}>Events</th>
              <th className={styles.th}>Officer role</th>
              <th className={`${styles.th} ${styles.thRight}`}>Dues paid</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((m) => (
              <tr key={m.id}>
                <td className={styles.td}>
                  <div className={styles.nameCell}>
                    <span style={{ fontWeight: 700 }}>{m.name}</span>
                    {m.officerRole ? <Badge tone="accent">{m.officerRole}</Badge> : null}
                  </div>
                  <div className={styles.nameSub}>
                    {m.email} · {m.major ?? "—"}
                  </div>
                </td>
                <td className={`${styles.td} ${styles.tdMuted}`}>{m.standing ?? "—"}</td>
                <td className={styles.td}>
                  <MemberSinceCell
                    member={m}
                    onNotify={onNotify}
                    onSaved={(memberSince) =>
                      setRoster((r) => r.map((row) => (row.id === m.id ? { ...row, memberSince } : row)))
                    }
                  />
                </td>
                <td className={`${styles.td} ${styles.tdMuted}`}>{m.eventsCount}</td>
                <td className={styles.td} style={{ minWidth: 160 }}>
                  <OfficerRoleCell
                    member={m}
                    isSelf={m.id === officerId}
                    roles={roles}
                    canChange={canChangePositions}
                    onNotify={onNotify}
                    onSaved={(positionKey) =>
                      setRoster((r) => r.map((row) => (row.id === m.id ? { ...row, positionKey } : row)))
                    }
                  />
                </td>
                <td className={`${styles.td} ${styles.tdRight}`}>
                  {m.officerRole ? (
                    <span className={styles.duesCell}>
                      <Badge tone="neutral">Exempt</Badge>
                    </span>
                  ) : (
                    <span className={styles.duesCell}>
                      {!m.duesPaid ? <Badge tone="warning">Owes $10</Badge> : null}
                      <Switch checked={m.duesPaid} onChange={() => toggleDues(m)} />
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {shown.length === 0 ? (
              <tr>
                <td className={`${styles.td} ${styles.tdMuted}`} colSpan={6}>
                  Nobody matches that.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <p className={styles.footNote}>
        Dues are cash only, handed to the treasurer. Flipping a switch here records that it happened — the site
        never takes a payment.
      </p>
    </div>
  );
}
