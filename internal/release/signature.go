// Package release implements the small, pinned signature format used for
// L4Way release checksums. The public key is stored on the Agent at install
// time, so a Controller command or download host cannot replace it later.
package release

import (
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

// These two domain-separation labels are immutable wire-format identifiers.
// They intentionally retain the pre-L4Way value so renaming the product does
// not silently rotate the pinned release key or invalidate existing signatures.
const signatureDomain = "flux-agent-release/v1"

// DeriveKeyPair deterministically separates the release-signing key from the
// Controller Noise private key. This keeps the signing key recoverable from a
// normal Controller backup without reusing the Noise key directly.
func DeriveKeyPair(controllerPrivateKey []byte) (ed25519.PublicKey, ed25519.PrivateKey, error) {
	if len(controllerPrivateKey) != 32 {
		return nil, nil, errors.New("Controller private key must be 32 bytes")
	}
	mac := hmac.New(sha256.New, controllerPrivateKey)
	_, _ = mac.Write([]byte("flux-release-signing-ed25519-v1"))
	privateKey := ed25519.NewKeyFromSeed(mac.Sum(nil))
	return privateKey.Public().(ed25519.PublicKey), privateKey, nil
}

func normalizeChecksum(value string) (string, error) {
	value = strings.ToLower(strings.TrimSpace(value))
	decoded, err := hex.DecodeString(value)
	if err != nil || len(decoded) != 32 {
		return "", errors.New("release checksum must be a SHA-256 hex digest")
	}
	return value, nil
}

// SignatureMessage is stable across release tools. It intentionally signs the
// parsed digest rather than a filename or URL, because only the archive bytes
// themselves are security relevant.
func SignatureMessage(checksum string) ([]byte, error) {
	checksum, err := normalizeChecksum(checksum)
	if err != nil {
		return nil, err
	}
	return []byte(signatureDomain + "\n" + checksum + "\n"), nil
}

func ParsePublicKey(value string) (ed25519.PublicKey, error) {
	decoded, err := decodeBase64(value)
	if err != nil || len(decoded) != ed25519.PublicKeySize {
		return nil, errors.New("release signing public key must be a base64 Ed25519 public key")
	}
	return ed25519.PublicKey(decoded), nil
}

func NormalizePublicKey(value string) (string, error) {
	key, err := ParsePublicKey(value)
	if err != nil {
		return "", err
	}
	return base64.RawStdEncoding.EncodeToString(key), nil
}

func ParsePrivateKey(value string) (ed25519.PrivateKey, error) {
	decoded, err := decodeBase64(value)
	if err != nil || len(decoded) != ed25519.PrivateKeySize {
		return nil, errors.New("release signing private key must be a base64 Ed25519 private key")
	}
	return ed25519.PrivateKey(decoded), nil
}

func EncodePublicKey(key ed25519.PublicKey) string {
	return base64.RawStdEncoding.EncodeToString(key)
}

func EncodePrivateKey(key ed25519.PrivateKey) string {
	return base64.RawStdEncoding.EncodeToString(key)
}

func SignChecksum(checksum string, privateKey ed25519.PrivateKey) (string, error) {
	if len(privateKey) != ed25519.PrivateKeySize {
		return "", errors.New("release signing private key is invalid")
	}
	message, err := SignatureMessage(checksum)
	if err != nil {
		return "", err
	}
	return base64.RawStdEncoding.EncodeToString(ed25519.Sign(privateKey, message)), nil
}

// ParseChecksum extracts the digest from the first non-empty SHA-256 checksum
// line. It accepts the normal `sha256sum` output, but does not trust filenames.
func ParseChecksum(contents []byte) (string, error) {
	for _, line := range strings.Split(string(contents), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		return normalizeChecksum(fields[0])
	}
	return "", errors.New("release checksum file is empty")
}

func VerifyChecksum(checksum, signature string, publicKey ed25519.PublicKey) error {
	if len(publicKey) != ed25519.PublicKeySize {
		return errors.New("release signing public key is invalid")
	}
	message, err := SignatureMessage(checksum)
	if err != nil {
		return err
	}
	decoded, err := decodeBase64(signature)
	if err != nil || len(decoded) != ed25519.SignatureSize {
		return errors.New("release signature must be a base64 Ed25519 signature")
	}
	if !ed25519.Verify(publicKey, message, decoded) {
		return fmt.Errorf("release signature verification failed")
	}
	return nil
}

func decodeBase64(value string) ([]byte, error) {
	value = strings.TrimSpace(value)
	if value == "" || strings.ContainsAny(value, "\r\n\t ") {
		return nil, errors.New("base64 value is empty or contains whitespace")
	}
	if decoded, err := base64.RawStdEncoding.DecodeString(value); err == nil {
		return decoded, nil
	}
	return base64.StdEncoding.DecodeString(value)
}
