import type { TeamWorkerView } from "@omp-desktop/protocol/agent-team";

export function teamWorkerDisplayName({ name, profileName }: TeamWorkerView): string {
  if (!profileName) return name;
  const task = name.toLowerCase();
  const profile = profileName.toLowerCase();
  if (task === profile || task.startsWith(`${profile} · `)) return name;
  return `${profileName} · ${name}`;
}
