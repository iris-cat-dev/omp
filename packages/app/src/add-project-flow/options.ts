import {
  isCompleteGitRemote,
  parseGitHubRemoteUrl,
  parseGitRemoteLocation,
} from "@omp-desktop/protocol/git-remote";
import type { TFunction } from "i18next";
import { shortenPath } from "@/utils/shorten-path";
import type { AddProjectHost, GithubRepositoryChoice } from "./model";

export type AddProjectMethodId = "directory-search" | "browse" | "github" | "new-directory";

export interface AddProjectMethodOption {
  id: AddProjectMethodId;
  label: string;
  description: string;
  disabled?: boolean;
}

export interface AddProjectPathOption {
  id: string;
  path: string;
  displayPath: string;
  secondaryText: string | null;
  disabled: boolean;
}

export function filterAddProjectHosts(hosts: AddProjectHost[], query: string): AddProjectHost[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return hosts;
  return hosts.filter(
    (host) =>
      host.label.toLowerCase().includes(normalized) ||
      host.serverId.toLowerCase().includes(normalized),
  );
}

export function buildAddProjectMethods(
  host: AddProjectHost,
  t: TFunction,
): AddProjectMethodOption[] {
  if (!host.canAddProject) return [];
  const options: AddProjectMethodOption[] = [];
  options.push({
    id: "directory-search",
    label: t("addProjectFlow.methods.directorySearch.label"),
    description: t("addProjectFlow.methods.directorySearch.description", { host: host.label }),
  });
  if (host.canBrowse) {
    options.push({
      id: "browse",
      label: t("addProjectFlow.methods.browse.label"),
      description: t("addProjectFlow.methods.browse.description", { host: host.label }),
    });
  }
  options.push({
    id: "github",
    label: t("addProjectFlow.methods.github.label"),
    description: githubMethodDescription(host, t),
    disabled: !host.canCloneGithubRepositories,
  });
  options.push({
    id: "new-directory",
    label: t("addProjectFlow.methods.newDirectory.label"),
    description: host.canCreateDirectory
      ? t("addProjectFlow.methods.newDirectory.description", { host: host.label })
      : t("addProjectFlow.methods.newDirectory.unavailableDescription"),
    disabled: !host.canCreateDirectory,
  });
  return options;
}

export function addProjectMethodEmptyText(host: AddProjectHost | null, t: TFunction): string {
  return host?.canAddProject === false
    ? t("addProjectFlow.updateHost")
    : t("addProjectFlow.noMatchingOptions");
}

function githubMethodDescription(host: AddProjectHost, t: TFunction): string {
  if (!host.canCloneGithubRepositories) {
    return t("addProjectFlow.methods.github.unavailableDescription");
  }
  if (host.canSearchGithubRepositories) {
    return t("addProjectFlow.methods.github.searchDescription");
  }
  return t("addProjectFlow.methods.github.manualDescription");
}

export function isWindowsDriveRoot(path: string): boolean {
  return /^[A-Za-z]:[\\/]$/u.test(path.trim());
}

export function extractWindowsDriveRoot(path: string): string | null {
  const match = /^([A-Za-z]):(?:[\\/]|$)/u.exec(path.trim());
  return match?.[1] ? `${match[1].toUpperCase()}:\\` : null;
}

export function normalizeBrowserDirectoryPath(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  if (trimmed === "~" || /^~[\\/]+$/u.test(trimmed)) return "~";
  if (/^\/+$/u.test(trimmed)) return "/";
  const bareDrive = /^([A-Za-z]):[\\/]*$/u.exec(trimmed);
  if (bareDrive?.[1]) {
    return `${bareDrive[1].toUpperCase()}:\\`;
  }
  if (/^[A-Za-z]:[\\/]/u.test(trimmed)) {
    const normalizedDrive = `${trimmed.slice(0, 1).toUpperCase()}${trimmed.slice(1)}`;
    return normalizedDrive.replace(/[\\/]+$/u, "");
  }
  if (/^\\\\[^\\/]+\\[^\\/]+/u.test(trimmed)) {
    return trimmed.replace(/[\\/]+$/u, "");
  }
  return trimmed.replace(/\/+$/u, "");
}

export function parseBrowserJumpPath(query: string): string | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  if (
    trimmed === "~" ||
    trimmed.startsWith("~/") ||
    trimmed.startsWith("~\\") ||
    trimmed.startsWith("/") ||
    /^\\\\[^\\/]+\\[^\\/]+/u.test(trimmed) ||
    /^[A-Za-z]:(?:[\\/]|$)/u.test(trimmed)
  ) {
    return normalizeBrowserDirectoryPath(trimmed);
  }
  return null;
}

export function pathBaseName(path: string): string {
  const raw = path.trim();
  if (raw === "/" || /^\/+$/u.test(raw)) return "/";
  if (isWindowsDriveRoot(raw)) return `${raw.slice(0, 1).toUpperCase()}:${raw.slice(2, 3)}`;
  const trimmed = raw.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] ?? trimmed;
}

export function buildManualGithubRepositoryChoices(query: string): GithubRepositoryChoice[] {
  const repo = query.trim();
  if (!repo) return [];

  if (isCompleteGitRemote(repo)) {
    const identity = parseGitHubRemoteUrl(repo);
    const location = parseGitRemoteLocation(repo);
    const remoteName = location ? pathBaseName(location.path).replace(/\.git$/u, "") : repo;
    return [
      {
        id: `manual:${repo}`,
        nameWithOwner: identity?.repo ?? remoteName,
        cloneUrl: repo,
        description: "Clone this repository URL",
        updatedAt: null,
      },
    ];
  }

  const shorthand = repo.match(/^([^\s/]+)\/([^\s/]+)$/u);
  if (!shorthand) return [];
  const nameWithOwner = `${shorthand[1]}/${shorthand[2]}`;
  return (["https", "ssh"] as const).map((cloneProtocol) => ({
    id: `manual:${cloneProtocol}:${nameWithOwner}`,
    nameWithOwner,
    cloneUrl: nameWithOwner,
    cloneProtocol,
    description: `Clone owner/repo via ${cloneProtocol.toUpperCase()}`,
    updatedAt: null,
  }));
}

export function parentDirectory(path: string): string | null {
  const raw = path.trim();
  if (!raw || raw === "~" || raw === "/" || /^\/+$/u.test(raw)) return null;
  if (
    isWindowsDriveRoot(raw) ||
    /^[A-Za-z]:$/u.test(raw) ||
    /^\\\\[^\\/]+\\[^\\/]+\\?$/u.test(raw)
  ) {
    return null;
  }
  const trimmed = raw.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (index < 0) return null;
  if (index === 0) return trimmed.slice(0, 1);
  const candidate = trimmed.slice(0, index);
  if (/^[A-Za-z]:$/u.test(candidate)) {
    const separator = trimmed[index] === "/" ? "/" : "\\";
    return `${candidate}${separator}`;
  }
  return candidate;
}

export function joinDirectoryPath(parent: string, name: string): string {
  const separator =
    (parent.includes("\\") || /^[A-Za-z]:$/u.test(parent)) && !parent.includes("/") ? "\\" : "/";
  const trimmedParent = parent.replace(/[\\/]+$/, "");
  const normalizedName = separator === "\\" ? name.replace(/\//g, "\\") : name;
  return `${trimmedParent}${separator}${normalizedName}`;
}

export function isSameDirectoryPath(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  if (!left || !right) return false;
  return (
    pathIdentity(normalizeBrowserDirectoryPath(left)) ===
    pathIdentity(normalizeBrowserDirectoryPath(right))
  );
}

export function isPathOnFilesystemRoot(path: string | null | undefined, root: string): boolean {
  if (!path) return false;
  const normalizedPath = normalizeBrowserDirectoryPath(path);
  const normalizedRoot = normalizeBrowserDirectoryPath(root);
  if (normalizedRoot === "/") {
    return normalizedPath.startsWith("/");
  }
  const pathDrive = extractWindowsDriveRoot(normalizedPath);
  const rootDrive = extractWindowsDriveRoot(normalizedRoot);
  if (pathDrive && rootDrive) {
    return pathDrive === rootDrive;
  }
  return isSameDirectoryPath(normalizedPath, normalizedRoot);
}

export interface DirectoryBrowserShortcut {
  id: string;
  label: string;
  path: string;
  kind: "home" | "root";
  active: boolean;
}

export function buildDirectoryBrowserShortcuts(input: {
  homePath: string | null;
  roots: readonly string[];
  currentPath: string | null;
  homeLabel: string;
}): DirectoryBrowserShortcut[] {
  if (input.roots.length === 0) return [];
  const homeTarget = input.homePath ?? "~";
  const atHome =
    input.currentPath !== null &&
    (input.currentPath === "~" ||
      (input.homePath !== null && isSameDirectoryPath(input.currentPath, input.homePath)));

  const shortcuts: DirectoryBrowserShortcut[] = [
    {
      id: "home",
      label: input.homeLabel,
      path: homeTarget,
      kind: "home",
      active: atHome,
    },
  ];

  for (const root of input.roots) {
    const normalizedRoot = normalizeBrowserDirectoryPath(root);
    if (!normalizedRoot) continue;
    shortcuts.push({
      id: `root:${normalizedRoot}`,
      label: normalizedRoot,
      path: normalizedRoot,
      kind: "root",
      active: !atHome && isPathOnFilesystemRoot(input.currentPath, normalizedRoot),
    });
  }

  return shortcuts;
}

export function buildSuggestedParentDirectories(projectPaths: string[]): string[] {
  const values = [
    ...projectPaths.flatMap((path) => {
      const parent = parentDirectory(path);
      return parent ? [parent] : [];
    }),
    "~/dev",
    "~/Developer",
    "~/src",
    "~/projects",
    "~/workspace",
    "~",
  ];
  return [...new Set(values)];
}

export function buildCloneLocationOptions(input: {
  parents: string[];
  repositoryName: string;
  existingPaths: string[];
}): AddProjectPathOption[] {
  const existing = new Set(input.existingPaths.map(pathIdentity));
  const seen = new Set<string>();
  return input.parents.flatMap((parent) => {
    const path = joinDirectoryPath(parent, input.repositoryName);
    const identity = pathIdentity(path);
    if (seen.has(identity)) return [];
    seen.add(identity);
    const pathExists = existing.has(identity);
    return [
      {
        id: parent,
        path: parent,
        displayPath: path,
        secondaryText: pathExists ? "Already exists" : `Parent directory: ${parent}`,
        disabled: pathExists,
      },
    ];
  });
}

function pathIdentity(path: string): string {
  const trimmed = shortenPath(path.trim()).replace(/\\/g, "/");
  const normalized = trimmed === "/" ? "/" : trimmed.replace(/\/+$/u, "");
  return /^[A-Za-z]:(?:\/|$)/u.test(normalized) || normalized.startsWith("//")
    ? normalized.toLowerCase()
    : normalized;
}
