package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

var queryImage = syscall.NewLazyDLL("kernel32.dll").NewProc("QueryFullProcessImageNameW")

// Never terminate a process. The installer, tools under resources, and another
// installation of OMP Desktop can all be running without owning this image.
func runningPID(target string) (uint32, error) {
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return 0, err
	}
	defer syscall.CloseHandle(snapshot)
	var proc syscall.ProcessEntry32
	proc.Size = uint32(unsafe.Sizeof(proc))
	for err = syscall.Process32First(snapshot, &proc); err == nil; err = syscall.Process32Next(snapshot, &proc) {
		if !strings.EqualFold(syscall.UTF16ToString(proc.ExeFile[:]), appName) {
			continue
		}
		const queryLimitedInformation = 0x1000
		h, err := syscall.OpenProcess(queryLimitedInformation, false, proc.ProcessID)
		if err != nil {
			continue // inaccessible or already exited; a real lock will fail the rename
		}
		var path [32768]uint16
		n := uint32(len(path))
		ok, _, _ := queryImage.Call(uintptr(h), 0, uintptr(unsafe.Pointer(&path[0])), uintptr(unsafe.Pointer(&n)))
		syscall.CloseHandle(h)
		if ok != 0 && strings.EqualFold(syscall.UTF16ToString(path[:n]), target) {
			return proc.ProcessID, nil
		}
	}
	if err != syscall.ERROR_NO_MORE_FILES {
		return 0, err
	}
	return 0, nil
}

func run(work string) (int, string) {
	if len(os.Args) != 4 {
		return 2, "invalid installer arguments"
	}
	operation, dir, previous := os.Args[1], filepath.Clean(os.Args[2]), os.Args[3]
	var payload string
	switch operation {
	case "install":
		payload = filepath.Join(work, "payload")
	case "uninstall":
	default:
		return 2, "unknown installation operation"
	}
	data, err := os.ReadFile(filepath.Join(work, "payload", manifestName))
	if err != nil {
		return 2, err.Error()
	}
	// The updater starts setup before Electron has finished quitting.
	target := filepath.Join(dir, appName)
	deadline := time.Now().Add(5 * time.Second)
	for {
		pid, err := runningPID(target)
		if err != nil {
			return 2, err.Error()
		}
		if pid == 0 {
			break
		}
		if time.Now().After(deadline) {
			return 3, fmt.Sprintf("%s (PID %d)", target, pid)
		}
		time.Sleep(250 * time.Millisecond)
	}
	if err := apply(dir, payload, data, previous); err != nil {
		var cleanup cleanupError
		switch {
		case errors.As(err, &cleanup):
			return 6, digest(data) + err.Error()
		case errors.Is(err, syscall.Errno(32)), errors.Is(err, syscall.Errno(33)):
			return 4, err.Error() // ERROR_SHARING_VIOLATION or ERROR_LOCK_VIOLATION
		case errors.Is(err, fs.ErrExist):
			return 5, err.Error()
		default:
			return 2, err.Error()
		}
	}
	return 0, digest(data)
}

func main() {
	exe, err := os.Executable()
	if err != nil {
		os.Exit(2)
	}
	work := filepath.Dir(exe)
	status, detail := run(work)
	// NSIS FileReadUTF16LE preserves non-ASCII paths regardless of the OEM code page.
	// Keep joined rollback errors on the same line as the original failure.
	detail = strings.ReplaceAll(detail, "\n", "; ")
	file, err := os.Create(filepath.Join(work, "result.txt"))
	if err != nil {
		os.Exit(2)
	}
	err = binary.Write(file, binary.LittleEndian, utf16.Encode([]rune(detail)))
	if file.Close() != nil || err != nil {
		os.Exit(2)
	}
	os.Exit(status)
}
