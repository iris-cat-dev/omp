package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

func put(t *testing.T, dir, name, contents string) {
	t.Helper()
	file := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(contents), 0644); err != nil {
		t.Fatal(err)
	}
}

func expectFile(t *testing.T, dir, name, want string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil || string(data) != want {
		t.Fatalf("%s: got %q, %v; want %q", name, data, err, want)
	}
}

func TestLegacyMigrationAndManagedUpdate(t *testing.T) {
	dir, packageDir := t.TempDir(), t.TempDir()
	put(t, dir, appName, "legacy")
	put(t, dir, uninstallName, "old")
	put(t, dir, "Setup.exe", "running")
	put(t, dir, "resources/notes.txt", "personal")
	first := `[{"name":"OMP Desktop.exe","size":2},{"name":"resources/old.dll","size":3}]`
	put(t, packageDir, manifestName, first)
	put(t, packageDir, appName, "v1")
	put(t, packageDir, uninstallName, "new")
	put(t, packageDir, "resources/old.dll", "dll")
	if err := apply(dir, packageDir, []byte(first), "legacy"); err != nil {
		t.Fatal(err)
	}
	expectFile(t, dir, appName, "v1")
	expectFile(t, dir, "Setup.exe", "running")

	second := `[{"name":"OMP Desktop.exe","size":2},{"name":"resources/new.dll","size":3}]`
	put(t, packageDir, manifestName, second)
	put(t, packageDir, appName, "v2")
	put(t, packageDir, "resources/new.dll", "dll")
	put(t, dir, "resources/new.dll", "user")
	if err := apply(dir, packageDir, []byte(second), digest([]byte(first))); !errors.Is(err, fs.ErrExist) {
		t.Fatalf("expected a collision, got %v", err)
	}
	expectFile(t, dir, "resources/new.dll", "user")
	expectFile(t, dir, "resources/old.dll", "dll")
	expectFile(t, dir, appName, "v1")
	if err := os.Remove(filepath.Join(dir, "resources/new.dll")); err != nil {
		t.Fatal(err)
	}
	if err := apply(dir, packageDir, []byte(second), digest([]byte(first))); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "resources/old.dll")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("obsolete managed file still present: %v", err)
	}
	put(t, dir, manifestName, `[{"name":"resources/notes.txt"}]`)
	if err := apply(dir, packageDir, []byte(second), digest([]byte(second))); err == nil {
		t.Fatal("accepted a modified inventory")
	}
	expectFile(t, dir, "resources/notes.txt", "personal")
	if err := apply(dir, "", []byte(second), digest([]byte(second))); err != nil {
		t.Fatal(err)
	}
	expectFile(t, dir, "resources/notes.txt", "personal")
	expectFile(t, dir, "Setup.exe", "running")
	for _, name := range []string{appName, uninstallName, manifestName, "resources/new.dll"} {
		if _, err := os.Stat(filepath.Join(dir, name)); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("%s survived uninstall: %v", name, err)
		}
	}
}

func TestUninstallRejectsRedirectedPackageDirectory(t *testing.T) {
	dir := t.TempDir()
	put(t, dir, "mine/data", "keep")
	if err := os.Symlink("mine", filepath.Join(dir, "resources")); err != nil {
		t.Skip(err)
	}
	files := []byte(`[{"name":"resources/data"}]`)
	if err := apply(dir, "", files, digest(files)); err == nil {
		t.Fatal("accepted a redirected directory")
	}
	expectFile(t, dir, "mine/data", "keep")
}
