package release

import (
	"crypto/ed25519"
	"crypto/rand"
	"testing"
)

func TestChecksumSignatureRoundTrip(t *testing.T) {
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	checksum := "3cae8e7cb8e8b1f57d5a5ee2f6093d5b95bb0f3dd1afaf7bdb2f3ff1434a9b82"
	signature, err := SignChecksum(checksum, privateKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyChecksum(checksum, signature, publicKey); err != nil {
		t.Fatalf("verify signature: %v", err)
	}
	if err := VerifyChecksum("0cae8e7cb8e8b1f57d5a5ee2f6093d5b95bb0f3dd1afaf7bdb2f3ff1434a9b82", signature, publicKey); err == nil {
		t.Fatal("signature unexpectedly verified a different digest")
	}
	if normalized, err := NormalizePublicKey(EncodePublicKey(publicKey)); err != nil || normalized != EncodePublicKey(publicKey) {
		t.Fatalf("normalized key=%q err=%v", normalized, err)
	}
}

func TestDerivedKeyPairIsStableAndSeparated(t *testing.T) {
	material := make([]byte, 32)
	for index := range material {
		material[index] = byte(index + 1)
	}
	firstPublic, firstPrivate, err := DeriveKeyPair(material)
	if err != nil {
		t.Fatal(err)
	}
	secondPublic, secondPrivate, err := DeriveKeyPair(material)
	if err != nil {
		t.Fatal(err)
	}
	if EncodePublicKey(firstPublic) != EncodePublicKey(secondPublic) || EncodePrivateKey(firstPrivate) != EncodePrivateKey(secondPrivate) {
		t.Fatal("derived release signing key changed for the same Controller identity")
	}
}
