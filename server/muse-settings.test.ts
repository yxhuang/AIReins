import assert from "node:assert/strict";
import { mkdtemp, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { antigravityMuseApproval, claudeMuseArgs, codexMuseArgs } from "./muse-mcp-config.js";
import { loadMuseSettings, museToolAuth, saveMuseSettings } from "./muse-settings.js";
import { ulid } from "./ulid.js";

const home = await mkdtemp(join(tmpdir(), "aireins-muse-settings-"));
try {
  assert.equal(loadMuseSettings(home), undefined);
  const settings = { profileDir: "/mnt/c/Users/test user/AppData/Local/AIReins-Muse", autoProjects: ["/work/project"] };
  saveMuseSettings(home, settings, true);
  assert.deepEqual(loadMuseSettings(home), settings);
  assert.throws(() => saveMuseSettings(home, settings, true), { code: "EEXIST" });
  saveMuseSettings(home, { ...settings, autoProjects: [] });
  assert.deepEqual(loadMuseSettings(home)?.autoProjects, []);
  await chmod(join(home, "muse.json"), 0o644);
  assert.equal(loadMuseSettings(home), undefined);

  const auth = museToolAuth(8790);
  const session = ulid();
  const credential = JSON.parse(auth.forSession(session));
  assert.equal(credential.port, 8790);
  assert.equal(auth.matches(session, `Bearer ${credential.token}`), true);
  assert.equal(auth.matches(ulid(), `Bearer ${credential.token}`), false);
  assert.equal(auth.matches(session, credential.token), false);
  assert.equal(museToolAuth(8790).matches(session, `Bearer ${credential.token}`), false);
  assert.ok(codexMuseArgs().includes('mcp_servers.aireins_muse.enabled_tools=["submit","status"]'));
  assert.deepEqual(claudeMuseArgs().slice(-2), ["mcp__aireins_muse__submit", "mcp__aireins_muse__status"]);
  const options = [{ kind: "allow_once", optionId: "allow" }, { kind: "reject_once", optionId: "deny" }];
  assert.equal(antigravityMuseApproval({ name: "mcp_aireins_muse_submit" }, options, true), "allow");
  assert.equal(antigravityMuseApproval({ name: "mcp_aireins_muse_submit" }, options, false), undefined);
  assert.equal(antigravityMuseApproval({ name: "mcp_other_aireins_muse_submit" }, options, true), undefined);
  assert.equal(antigravityMuseApproval({ name: "mcp_aireins_muse_status" }, [options[1]!], true), undefined);
} finally {
  await rm(home, { recursive: true, force: true });
}
console.log("Muse settings and per-session provider configuration tests passed");
