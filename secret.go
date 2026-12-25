package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
)

// Links to outside calendars and keys of other services can open private
// things elsewhere. They are encrypted with a key that lies next to the
// database but is not part of its backups or exports.

const hidden = "•••"

type keepSecret struct{}

func secretKey(dataDir string) ([]byte, error) {
	path := filepath.Join(dataDir, "secret.key")
	k, err := os.ReadFile(path)
	if err == nil && len(k) == 32 {
		return k, nil
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	k = make([]byte, 32)
	rand.Read(k)
	return k, os.WriteFile(path, k, 0o600)
}

func (s *server) box() cipher.AEAD {
	block, _ := aes.NewCipher(s.key) // the key always has 32 bytes
	gcm, _ := cipher.NewGCM(block)
	return gcm
}

func (s *server) hide(text string) string {
	if text == "" {
		return ""
	}
	nonce := make([]byte, 12)
	rand.Read(nonce)
	return b64.EncodeToString(s.box().Seal(nonce, nonce, []byte(text), nil))
}

var errSecret = errors.New("This has to be entered again, because the server's key changed.")

func (s *server) reveal(stored string) (string, error) {
	if stored == "" {
		return "", nil
	}
	b, err := b64.DecodeString(stored)
	if err != nil || len(b) < 12 {
		return "", errSecret
	}
	t, err := s.box().Open(nil, b[:12], b[12:], nil)
	if err != nil {
		return "", errSecret
	}
	return string(t), nil
}
