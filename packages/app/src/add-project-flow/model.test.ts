import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  backAddProjectPage,
  chooseAddProjectHost,
  currentAddProjectPage,
  moveAddProjectActiveIndex,
  moveAddProjectSelection,
  openAddProjectFlow,
  openDirectorySearchPage,
  openDirectoryBrowserPage,
  openGithubLocationPage,
  openNewDirectoryNamePage,
  openNewDirectoryParentPage,
  setAddProjectActiveIndex,
  setAddProjectPageInput,
  setNewDirectoryName,
  type AddProjectHost,
} from "./model";
import {
  addProjectMethodEmptyText,
  buildAddProjectMethods,
  buildCloneLocationOptions,
  buildDirectoryBrowserShortcuts,
  buildManualGithubRepositoryChoices,
  joinDirectoryPath,
  normalizeBrowserDirectoryPath,
  parentDirectory,
  parseBrowserJumpPath,
  pathBaseName,
} from "./options";

const t = i18n.getFixedT("en");

const HOST: AddProjectHost = {
  serverId: "host-1",
  label: "Local",
  canAddProject: true,
  canBrowse: true,
  canCloneGithubRepositories: true,
  canSearchGithubRepositories: true,
  canCreateDirectory: true,
};

describe("Add Project navigation", () => {
  it("skips a single connected host without adding it to history", () => {
    const state = openAddProjectFlow({ hosts: [HOST] });

    expect(currentAddProjectPage(state)).toEqual({
      kind: "method",
      hostId: "host-1",
      activeIndex: 0,
      error: null,
      isSubmitting: false,
    });
    expect(backAddProjectPage(state)).toBeNull();
  });

  it("restores page input and selection after Back", () => {
    const secondHost = { ...HOST, serverId: "host-2", label: "Remote" };
    let state = openAddProjectFlow({ hosts: [HOST, secondHost] });
    state = setAddProjectPageInput(state, "rem");
    state = setAddProjectActiveIndex(state, 1);
    state = chooseAddProjectHost(state, secondHost.serverId);
    state = openDirectorySearchPage(state, secondHost.serverId);

    state = backAddProjectPage(state) ?? state;
    state = backAddProjectPage(state) ?? state;

    expect(currentAddProjectPage(state)).toEqual({
      kind: "host",
      query: "rem",
      activeIndex: 1,
      error: null,
    });
  });

  it("tracks remote directory browsing as navigable page history", () => {
    let state = openAddProjectFlow({ hosts: [HOST] });
    state = openDirectoryBrowserPage(state, HOST.serverId);
    state = setAddProjectPageInput(state, "proj");
    state = openDirectoryBrowserPage(state, HOST.serverId, "~/projects");
    state = openDirectoryBrowserPage(state, HOST.serverId, null);

    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "directory-browser",
      path: null,
      query: "",
    });
    state = backAddProjectPage(state) ?? state;
    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "directory-browser",
      path: "~/projects",
      query: "",
    });
    state = backAddProjectPage(state) ?? state;
    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "directory-browser",
      path: "~",
      query: "proj",
    });
  });

  it("wraps keyboard selection in both directions", () => {
    expect(moveAddProjectActiveIndex(2, 3, "next")).toBe(0);
    expect(moveAddProjectActiveIndex(0, 3, "previous")).toBe(2);
    expect(moveAddProjectSelection(0, [true, false, true], "next")).toBe(2);
  });

  it("restores a directory name after returning to and reselecting its parent", () => {
    let state = openAddProjectFlow({ hosts: [HOST] });
    state = openNewDirectoryParentPage(state, HOST.serverId);
    state = openNewDirectoryNamePage(state, HOST.serverId, "~/dev");
    state = setNewDirectoryName(state, "command-center");
    state = backAddProjectPage(state) ?? state;
    state = openNewDirectoryNamePage(state, HOST.serverId, "~/dev");

    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "new-directory-name",
      parentPath: "~/dev",
      name: "command-center",
    });
  });

  it("restores the GitHub destination query and active parent when reopening a repository", () => {
    const repository = {
      id: "repo-1",
      nameWithOwner: "getpaseo/paseo",
      cloneUrl: "git@github.com:getpaseo/paseo.git",
      description: null,
      visibility: "public",
      updatedAt: null,
    };
    let state = openAddProjectFlow({ hosts: [HOST] });
    state = openGithubLocationPage(state, HOST.serverId, repository);
    state = setAddProjectPageInput(state, "~/dev");
    state = setAddProjectActiveIndex(state, 2);
    state = backAddProjectPage(state) ?? state;
    state = openGithubLocationPage(state, HOST.serverId, repository);

    expect(currentAddProjectPage(state)).toMatchObject({
      kind: "github-location",
      query: "~/dev",
      activeIndex: 2,
    });
  });
});

describe("Add Project options", () => {
  it("hides every mutating method when the host lacks stable project identity", () => {
    const outdatedHost = { ...HOST, canAddProject: false };

    expect(buildAddProjectMethods(outdatedHost, t)).toEqual([]);
    expect(addProjectMethodEmptyText(outdatedHost, t)).toBe("Update the host to use Add Project.");
  });

  it("keeps host-upgrade methods discoverable while hiding unavailable Browse", () => {
    expect(
      buildAddProjectMethods(
        {
          ...HOST,
          canBrowse: false,
          canCloneGithubRepositories: false,
          canSearchGithubRepositories: false,
          canCreateDirectory: false,
        },
        t,
      ),
    ).toEqual([
      {
        id: "directory-search",
        label: "Search for directory",
        description: "Find a directory on Local",
      },
      {
        id: "github",
        label: "Clone from GitHub",
        description: "Update this host to clone GitHub repositories",
        disabled: true,
      },
      {
        id: "new-directory",
        label: "New directory",
        description: "Update this host to create directories",
        disabled: true,
      },
    ]);
  });

  it("offers Browse for a remote host without GitHub or directory creation support", () => {
    expect(
      buildAddProjectMethods(
        {
          ...HOST,
          label: "Remote",
          canCloneGithubRepositories: false,
          canSearchGithubRepositories: false,
          canCreateDirectory: false,
        },
        t,
      ),
    ).toContainEqual({
      id: "browse",
      label: "Browse",
      description: "Choose a directory on Remote",
    });
  });

  it("offers manual URL and protocol-specific owner/repo clone choices", () => {
    expect(buildManualGithubRepositoryChoices("git@github.com:getpaseo/paseo.git")).toEqual([
      expect.objectContaining({
        id: "manual:git@github.com:getpaseo/paseo.git",
        nameWithOwner: "getpaseo/paseo",
        cloneUrl: "git@github.com:getpaseo/paseo.git",
      }),
    ]);
    expect(buildManualGithubRepositoryChoices("getpaseo/paseo")).toEqual([
      expect.objectContaining({ cloneProtocol: "https", cloneUrl: "getpaseo/paseo" }),
      expect.objectContaining({ cloneProtocol: "ssh", cloneUrl: "getpaseo/paseo" }),
    ]);
    expect(buildManualGithubRepositoryChoices("paseo")).toEqual([]);
  });

  it("shows final clone paths while retaining parent paths as values", () => {
    expect(
      buildCloneLocationOptions({
        parents: ["~/dev", "~/workspace"],
        repositoryName: "paseo",
        existingPaths: ["~/workspace/paseo"],
      }),
    ).toEqual([
      {
        id: "~/dev",
        path: "~/dev",
        displayPath: "~/dev/paseo",
        secondaryText: "Parent directory: ~/dev",
        disabled: false,
      },
      {
        id: "~/workspace",
        path: "~/workspace",
        displayPath: "~/workspace/paseo",
        secondaryText: "Already exists",
        disabled: true,
      },
    ]);
  });

  it("shows equivalent absolute-home and tilde destinations only once", () => {
    expect(
      buildCloneLocationOptions({
        parents: ["/Users/moboudra/dev", "~/dev"],
        repositoryName: "dotfiles",
        existingPaths: [],
      }),
    ).toEqual([
      {
        id: "/Users/moboudra/dev",
        path: "/Users/moboudra/dev",
        displayPath: "/Users/moboudra/dev/dotfiles",
        secondaryText: "Parent directory: /Users/moboudra/dev",
        disabled: false,
      },
    ]);
  });

  it("handles Windows drive roots, UNC roots, and POSIX parents without losing separators", () => {
    expect(parentDirectory("C:\\Users\\Alice")).toBe("C:\\Users");
    expect(parentDirectory("C:\\Users")).toBe("C:\\");
    expect(parentDirectory("C:/Users")).toBe("C:/");
    expect(parentDirectory("C:\\")).toBeNull();
    expect(parentDirectory("\\\\nas\\share\\repos")).toBe("\\\\nas\\share");
    expect(parentDirectory("\\\\nas\\share")).toBeNull();
    expect(parentDirectory("/Users/alice")).toBe("/Users");
    expect(parentDirectory("/Users")).toBe("/");
    expect(parentDirectory("/")).toBeNull();

    expect(joinDirectoryPath("C:\\", "Projects")).toBe("C:\\Projects");
    expect(joinDirectoryPath("C:\\Users", "Alice")).toBe("C:\\Users\\Alice");
    expect(joinDirectoryPath("C:/", "Projects")).toBe("C:/Projects");
    expect(joinDirectoryPath("/", "Volumes")).toBe("/Volumes");
    expect(joinDirectoryPath("\\\\nas\\share\\", "repos")).toBe("\\\\nas\\share\\repos");

    expect(pathBaseName("C:\\")).toBe("C:\\");
    expect(pathBaseName("/")).toBe("/");
    expect(pathBaseName("D:\\Projects\\app")).toBe("app");
  });

  it("parses and normalizes browser jump paths including bare Windows drive letters", () => {
    expect(normalizeBrowserDirectoryPath("d:")).toBe("D:\\");
    expect(normalizeBrowserDirectoryPath("d:/")).toBe("D:\\");
    expect(normalizeBrowserDirectoryPath("d:\\Projects\\")).toBe("D:\\Projects");
    expect(parseBrowserJumpPath("e:")).toBe("E:\\");
    expect(parseBrowserJumpPath("D:\\Work\\")).toBe("D:\\Work");
    expect(parseBrowserJumpPath("\\\\nas\\share\\")).toBe("\\\\nas\\share");
    expect(parseBrowserJumpPath("/Volumes/SSD/")).toBe("/Volumes/SSD");
    expect(parseBrowserJumpPath("~")).toBe("~");
    expect(parseBrowserJumpPath("projects")).toBeNull();
    expect(parseBrowserJumpPath("c:relative")).toBeNull();
  });

  it("builds active home and drive shortcuts for Windows and POSIX hosts", () => {
    expect(
      buildDirectoryBrowserShortcuts({
        homePath: "C:\\Users\\Alice",
        roots: ["C:\\", "D:\\", "E:\\"],
        currentPath: "C:\\Users\\Alice",
        homeLabel: "Home",
      }),
    ).toEqual([
      { id: "home", label: "Home", path: "C:\\Users\\Alice", kind: "home", active: true },
      { id: "root:C:\\", label: "C:\\", path: "C:\\", kind: "root", active: false },
      { id: "root:D:\\", label: "D:\\", path: "D:\\", kind: "root", active: false },
      { id: "root:E:\\", label: "E:\\", path: "E:\\", kind: "root", active: false },
    ]);

    expect(
      buildDirectoryBrowserShortcuts({
        homePath: "C:\\Users\\Alice",
        roots: ["C:\\", "D:\\", "E:\\"],
        currentPath: "D:\\Projects",
        homeLabel: "Home",
      }),
    ).toEqual([
      { id: "home", label: "Home", path: "C:\\Users\\Alice", kind: "home", active: false },
      { id: "root:C:\\", label: "C:\\", path: "C:\\", kind: "root", active: false },
      { id: "root:D:\\", label: "D:\\", path: "D:\\", kind: "root", active: true },
      { id: "root:E:\\", label: "E:\\", path: "E:\\", kind: "root", active: false },
    ]);
  });
});
