package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
)

const (
	appName       = "OMP Desktop.exe"
	uninstallName = "Uninstall OMP Desktop.exe"
	manifestName  = ".omp-installed-files.json"
)

type entry struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
}

func digest(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

func inventory(data []byte) ([]entry, error) {
	var files []entry
	if err := json.Unmarshal(data, &files); err != nil {
		return nil, err
	}
	for i := range files {
		name, err := filepath.Localize(files[i].Name)
		if err != nil || name == "." || files[i].Size < 0 {
			return nil, fmt.Errorf("invalid package path: %q", files[i].Name)
		}
		files[i].Name = name
	}
	// NSIS embeds these separately from the application archive.
	return append(files, entry{uninstallName, -1}, entry{manifestName, -1}), nil
}

// The uninstaller uses its own embedded inventory. An upgrade can additionally
// retire obsolete files from a previous inventory pinned by the install registry key.
func apply(dir, payload string, embedded []byte, previous string) error {
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() || !filepath.IsAbs(dir) || filepath.Dir(dir) == dir {
		return fmt.Errorf("unsafe installation directory: %s", dir)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	files, err := inventory(embedded)
	if err != nil {
		return err
	}
	if payload == "" {
		if previous != digest(embedded) {
			return fmt.Errorf("uninstaller does not match the registered installation: %s", dir)
		}
		return replace(root, nil, files, nil)
	}

	source, err := os.OpenRoot(payload)
	if err != nil {
		return err
	}
	defer source.Close()
	var old []entry
	switch previous {
	case "": // Fresh install: never overwrite a pre-existing file.
	case "legacy":
		// An older uninstaller deletes its entire directory. Never run it or
		// claim obsolete paths that we cannot distinguish from user files.
		for _, name := range []string{appName, uninstallName} {
			if f, err := root.Lstat(name); err != nil || !f.Mode().IsRegular() {
				return fmt.Errorf("cannot verify previous installation: %s", name)
			}
		}
		old = files[:len(files)-1] // no manifest in legacy versions
	default:
		data, err := root.ReadFile(manifestName)
		if err != nil {
			return err
		}
		if digest(data) != previous {
			return fmt.Errorf("installation inventory changed: %s", manifestName)
		}
		old, err = inventory(data)
		if err != nil {
			return err
		}
	}
	return replace(root, source, old, files)
}

// Check each parent once. In addition to os.Root's escape protection, do not
// follow a junction or symlink to a different location *inside* the install.
func checkParents(root *os.Root, dirs map[string]bool, name string) error {
	parent := filepath.Dir(name)
	if _, checked := dirs[parent]; parent == "." || checked {
		return nil
	}
	if err := checkParents(root, dirs, parent); err != nil {
		return err
	}
	info, err := root.Lstat(parent)
	if err == nil && !info.IsDir() {
		return fmt.Errorf("not a package directory: %s", parent)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	dirs[parent] = err == nil
	return nil
}

// Retrying after commit would use the old registry digest against new files.
type cleanupError struct{ error }

// Move only owned files aside on the same volume. If a file is locked or a
// new path collides with user data, restore the previous installation.
func replace(root, source *os.Root, old, next []entry) (err error) {
	dirs := make(map[string]bool)
	for _, list := range [][]entry{old, next} {
		for _, file := range list {
			if err := checkParents(root, dirs, file.Name); err != nil {
				return err
			}
		}
	}
	backup, err := os.MkdirTemp(root.Name(), ".omp-rollback-")
	if err != nil {
		return err
	}
	parents := make([]string, 0, len(dirs))
	for dir := range dirs {
		parents = append(parents, dir)
	}
	slices.Sort(parents)
	moved := make([]string, 0, len(old))
	written := make([]string, 0, len(next))
	backupName := filepath.Base(backup)
	saved := func(i int) string { return filepath.Join(backupName, strconv.Itoa(i)) }
	defer func() {
		rollback := err != nil
		if rollback {
			for _, name := range written {
				if remove := root.Remove(name); remove != nil {
					err = errors.Join(err, remove)
				}
			}
			for i, name := range moved {
				if restore := root.Rename(saved(i), name); restore != nil {
					err = errors.Join(err, fmt.Errorf("backup: %s: %w", backup, restore))
				}
			}
		} else {
			for i := range moved {
				if remove := root.Remove(saved(i)); remove != nil && err == nil {
					err = cleanupError{fmt.Errorf("%s: %w", backup, remove)}
				}
			}
		}
		// A nonempty directory belongs to the user. Never recurse into it.
		_ = root.Remove(backupName)
		for _, dir := range slices.Backward(parents) {
			if rollback && dirs[dir] {
				continue
			}
			if info, e := root.Lstat(dir); e == nil && info.IsDir() {
				_ = root.Remove(dir)
			}
		}
	}()
	for _, file := range old {
		info, err := root.Lstat(file.Name)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("not a package file: %s", file.Name)
		}
		if err := root.Rename(file.Name, saved(len(moved))); err != nil {
			return err
		}
		moved = append(moved, file.Name)
	}
	if source != nil {
		for _, dir := range parents {
			if !dirs[dir] {
				if err := root.Mkdir(dir, 0755); err != nil {
					return err
				}
			}
		}
	}
	for _, file := range next {
		out, err := root.OpenFile(file.Name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if err != nil {
			return err
		}
		written = append(written, file.Name)
		if err := copyFile(source, file, out); err != nil {
			return err
		}
	}
	return nil
}

func copyFile(source *os.Root, file entry, out *os.File) (err error) {
	defer func() { err = errors.Join(err, out.Close()) }()
	in, err := source.Open(file.Name)
	if err != nil {
		return err
	}
	defer in.Close()
	count, err := io.Copy(out, in)
	if err != nil {
		return err
	}
	if file.Size >= 0 && count != file.Size {
		return fmt.Errorf("incomplete extraction: %s", file.Name)
	}
	return nil
}
