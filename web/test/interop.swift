// Comprueba contra CryptoKit (lo que usa la app nativa) el cifrado de src/crypto.js.
// Uso: swift interop.swift seal <pubJS>            -> imprime "<privSwift> <pubSwift> <cifrado>"
//      swift interop.swift open <privSwift> <pubJS> <cifradoJS> -> imprime el texto
import CryptoKit
import Foundation

func key(_ priv: Curve25519.KeyAgreement.PrivateKey, _ remoteB64: String) throws -> SymmetricKey {
    let remote = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: Data(base64Encoded: remoteB64)!)
    return try priv.sharedSecretFromKeyAgreement(with: remote).hkdfDerivedSymmetricKey(
        using: SHA256.self, salt: Data("i2i-relay-v1".utf8), sharedInfo: Data("message-body".utf8), outputByteCount: 32)
}

let args = CommandLine.arguments
if args[1] == "seal" {
    let priv = Curve25519.KeyAgreement.PrivateKey()
    let box = try ChaChaPoly.seal(Data("hola desde Swift ñ 👋".utf8), using: try key(priv, args[2]))
    print(priv.rawRepresentation.base64EncodedString(), priv.publicKey.rawRepresentation.base64EncodedString(), box.combined.base64EncodedString())
} else {
    let priv = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: Data(base64Encoded: args[2])!)
    let box = try ChaChaPoly.SealedBox(combined: Data(base64Encoded: args[4])!)
    print(String(data: try ChaChaPoly.open(box, using: try key(priv, args[3])), encoding: .utf8)!)
}
