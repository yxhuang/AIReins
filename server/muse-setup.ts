import { workbenchHome } from "./persistence.js";
import { museProfilePath, openMuseLogin } from "./muse-browser.js";
import { loadMuseSettings, saveMuseSettings } from "./muse-settings.js";

const settings = loadMuseSettings(workbenchHome);
const profile = process.argv[2] ?? settings?.profileDir;
if (!profile || !museProfilePath(profile) || (settings && profile !== settings.profileDir)) {
  console.error("Use npm run muse:setup -- '/mnt/c/Users/<Windows user>/AppData/Local/AIReins-Muse'");
  process.exitCode = 1;
} else {
  try {
    await openMuseLogin(profile);
    if (!settings) saveMuseSettings(workbenchHome, { profileDir: profile, autoProjects: [] }, true);
    console.log("Muse window opened. Sign in there if prompted.");
  } catch {
    console.error("Could not open or configure the dedicated Muse window.");
    process.exitCode = 1;
  }
}
