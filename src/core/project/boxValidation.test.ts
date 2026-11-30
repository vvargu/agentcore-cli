import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectSpec } from "../../projectSchemas/project";
import type { ProjectRuntime } from "../../projectSchemas/runtime";
import { BOX_RELEASE } from "./backends/boxRelease";
import {
  assertBoxCodeZipRuntimesStartBox,
  assertBoxProjectRuntimes,
  assertBoxRuntimesHaveBoxVersion,
  assertBoxRuntimesHaveProfiles,
  assertNoBoxContainerLocal,
  assertNoBoxContainerSwitch,
  syncKeepsBoxEntrypoint,
  validateBoxRuntimes,
} from "./boxValidation";

/** A box runtime `agent`, as create writes it for a CodeZip box template, with `overrides`. */
function boxRuntime(overrides: Partial<ProjectRuntime> = {}): ProjectRuntime {
  return {
    name: "agent",
    build: "CodeZip",
    entrypoint: "start.py",
    codeLocation: "app/agent",
    runtimeVersion: "PYTHON_3_14",
    protocol: "HTTP",
    box: { version: BOX_RELEASE.version },
    ...overrides,
  } as ProjectRuntime;
}

/** A project with `runtime`: a Box project unless `boxProject` is false. */
function spec(runtime: ProjectRuntime, boxProject = true): ProjectSpec {
  return specOf([runtime], boxProject);
}

/** A project with `runtimes`: a Box project unless `boxProject` is false. */
function specOf(runtimes: ProjectRuntime[], boxProject = true): ProjectSpec {
  return {
    name: "demo",
    ...(boxProject && { projectType: "box" }),
    runtimes,
  } as unknown as ProjectSpec;
}

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A project root with a local box profile for each runtime in `withProfiles`. */
function projectRoot(...withProfiles: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "box-validation-"));
  roots.push(root);
  for (const name of withProfiles) {
    const dir = join(root, ".box", name, "local");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "profile.toml"), "");
  }
  return root;
}

describe("assertBoxRuntimesHaveBoxVersion", () => {
  test.each(["Container", "CodeZip"] as const)(
    "refuses a %s runtime of a Box project with no box.version, and names the pinned release",
    (build) => {
      const { box: _box, ...runtime } = boxRuntime({ build });

      expect(() => assertBoxRuntimesHaveBoxVersion(spec(runtime as ProjectRuntime))).toThrow(
        'runtime "agent" has no box.version in agentcore.json, but every runtime of a Box ' +
          `project runs in a box. Add "box": { "version": "${BOX_RELEASE.version}" } to the ` +
          "runtime in agentcore.json, then retry.",
      );
    },
  );

  test.each([
    ["a Box project whose runtimes have box.version", spec(boxRuntime())],
    [
      "a runtime with no box.version outside a Box project",
      spec(boxRuntime({ box: undefined }), false),
    ],
  ])("accepts %s", (_, project) => {
    expect(() => assertBoxRuntimesHaveBoxVersion(project)).not.toThrow();
  });
});

describe("assertBoxCodeZipRuntimesStartBox", () => {
  test("refuses a CodeZip box runtime whose entrypoint is not start.py", () => {
    expect(() =>
      assertBoxCodeZipRuntimesStartBox(spec(boxRuntime({ entrypoint: "main.py" }))),
    ).toThrow(
      'runtime "agent" runs its agent in a box (it has box.version in agentcore.json), but its ' +
        "entrypoint is main.py, so AgentCore Runtime would run the agent with no box. Set " +
        '"entrypoint": "start.py" for the runtime in agentcore.json, and keep start.py in ' +
        "app/agent, then retry.",
    );
  });

  test.each([
    ["start.py", spec(boxRuntime())],
    ["start.py with a handler", spec(boxRuntime({ entrypoint: "start.py:main" }))],
    // A container image starts box itself, whatever its entrypoint.
    ["a container runtime", spec(boxRuntime({ build: "Container", entrypoint: "main.py" }))],
    ["a runtime with no box", spec(boxRuntime({ box: undefined, entrypoint: "main.py" }))],
    ["a runtime outside a Box project", spec(boxRuntime({ entrypoint: "main.py" }), false)],
  ])("accepts %s", (_, project) => {
    expect(() => assertBoxCodeZipRuntimesStartBox(project)).not.toThrow();
  });
});

describe("assertNoBoxContainerLocal", () => {
  test("refuses a ContainerLocal runtime of a Box project, and names the box container template", () => {
    expect(() =>
      assertNoBoxContainerLocal(
        spec(boxRuntime({ build: "ContainerLocal", dockerfile: "Dockerfile" })),
      ),
    ).toThrow(
      'runtime "agent" has build ContainerLocal, but a Box project supports only box runtimes, ' +
        "and a ContainerLocal image runs its agent with no box. Set " +
        '"build": "CodeZip", or create the agent from the agent-python-strands-box-container ' +
        "template, whose image starts box, then retry.",
    );
  });

  test.each([
    ["a CodeZip box runtime", spec(boxRuntime())],
    ["a Container box runtime", spec(boxRuntime({ build: "Container" }))],
    [
      "a ContainerLocal runtime outside a Box project",
      spec(boxRuntime({ build: "ContainerLocal" }), false),
    ],
  ])("accepts %s", (_, project) => {
    expect(() => assertNoBoxContainerLocal(project)).not.toThrow();
  });
});

describe("assertBoxRuntimesHaveProfiles", () => {
  test("refuses a second runtime with no profile.toml, and says a Box project supports only box runtimes", () => {
    const root = projectRoot("agent");

    expect(() =>
      assertBoxRuntimesHaveProfiles(root, [boxRuntime(), boxRuntime({ name: "second" })]),
    ).toThrow(
      'runtime "second" has no box profile: .box/second/local/profile.toml does not exist. ' +
        "A Box project supports only box runtimes, and each runtime needs its own box profile. " +
        "Add .box/second/local/profile.toml, or remove the runtime from agentcore.json and add " +
        "it with agentcore add runtime, which writes the profile, then retry.",
    );
  });

  test("names each runtime with no profile, one line each", () => {
    expect(() =>
      assertBoxRuntimesHaveProfiles(projectRoot(), [
        boxRuntime({ name: "one" }),
        boxRuntime({ name: "two" }),
      ]),
    ).toThrow(/runtime "one" has no box profile[^\n]*\nruntime "two" has no box profile/);
  });

  test("accepts runtimes that each have a profile", () => {
    const root = projectRoot("agent", "second");

    expect(() =>
      assertBoxRuntimesHaveProfiles(root, [boxRuntime(), boxRuntime({ name: "second" })]),
    ).not.toThrow();
  });
});

describe("assertBoxProjectRuntimes", () => {
  test("refuses a second runtime with no box.version before it looks for its profile", () => {
    const second = boxRuntime({ name: "second", box: undefined });

    expect(() =>
      assertBoxProjectRuntimes(specOf([boxRuntime(), second]), projectRoot("agent")),
    ).toThrow('runtime "second" has no box.version');
  });

  test("refuses a second box runtime with no profile.toml", () => {
    const second = boxRuntime({ name: "second" });

    expect(() =>
      assertBoxProjectRuntimes(specOf([boxRuntime(), second]), projectRoot("agent")),
    ).toThrow('runtime "second" has no box profile: .box/second/local/profile.toml');
  });

  test("refuses a ContainerLocal runtime", () => {
    const local = boxRuntime({ name: "local", build: "ContainerLocal" });

    expect(() =>
      assertBoxProjectRuntimes(specOf([boxRuntime(), local]), projectRoot("agent", "local")),
    ).toThrow('runtime "local" has build ContainerLocal');
  });

  test("accepts a project that is not a Box project, with no profiles", () => {
    const plain = boxRuntime({ box: undefined, entrypoint: "main.py" });

    expect(() => assertBoxProjectRuntimes(spec(plain, false), projectRoot())).not.toThrow();
  });
});

describe("validateBoxRuntimes", () => {
  test("runs every check", () => {
    const root = projectRoot("agent");

    expect(() => validateBoxRuntimes(spec(boxRuntime({ box: undefined })), root)).toThrow(
      "has no box.version",
    );
    expect(() => validateBoxRuntimes(spec(boxRuntime({ entrypoint: "main.py" })), root)).toThrow(
      "but its entrypoint is main.py",
    );
    expect(() => validateBoxRuntimes(spec(boxRuntime()), projectRoot())).toThrow(
      "has no box profile",
    );
    expect(() => validateBoxRuntimes(spec(boxRuntime({ build: "ContainerLocal" })), root)).toThrow(
      "has build ContainerLocal",
    );
    expect(() => validateBoxRuntimes(spec(boxRuntime()), root)).not.toThrow();
  });
});

describe("assertNoBoxContainerSwitch", () => {
  test("refuses to make a CodeZip box runtime a container build, and names the box template", () => {
    expect(() => assertNoBoxContainerSwitch(true, boxRuntime(), "app/agent/")).toThrow(
      'runtime "agent" runs its agent in a box as a CodeZip agent, but app/agent/ has a ' +
        "Dockerfile, which would make it a container build that runs the agent with no box. " +
        "Remove the Dockerfile, or create the agent from the agent-python-strands-box-container " +
        "template, whose image starts box.",
    );
  });

  test.each([
    ["outside a Box project", false, boxRuntime()],
    ["for a runtime with no box", true, boxRuntime({ box: undefined })],
    ["for a container runtime", true, boxRuntime({ build: "Container" })],
  ])("accepts the switch %s", (_, boxProject, runtime) => {
    expect(() => assertNoBoxContainerSwitch(boxProject, runtime, "app/agent/")).not.toThrow();
  });
});

describe("syncKeepsBoxEntrypoint", () => {
  test.each([
    ["a CodeZip box runtime with start.py", true, boxRuntime(), true],
    ["a runtime outside a Box project", false, boxRuntime(), false],
    ["a runtime with no box", true, boxRuntime({ box: undefined }), false],
    [
      "a box runtime whose entrypoint is not start.py",
      true,
      boxRuntime({ entrypoint: "main.py" }),
      false,
    ],
    ["a container box runtime", true, boxRuntime({ build: "Container" }), false],
  ])("is right for %s", (_, boxProject, runtime, expected) => {
    expect(syncKeepsBoxEntrypoint(boxProject, runtime)).toBe(expected);
  });
});
