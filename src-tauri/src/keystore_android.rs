//! Android secret storage. There is no Secret Service on Android, so the
//! desktop store would refuse every save. Here the secret is encrypted with an
//! AES-GCM key held in the Android Keystore (hardware-backed where the phone
//! supports it) and only the ciphertext is written to app-private storage.
//!
//! The Keystore is reached over JNI through the context tao already installs
//! (tao's ndk glue calls `ndk_context::initialize_android_context` before the
//! first activity resume), so this module needs no Kotlin of its own.

use crate::error::{AppError, Result};
use crate::keystore::SecretStore;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use jni::objects::{JByteArray, JObject, JObjectArray, JValue};
use jni::sys::{jint, jsize};
use sha2::Digest as _;
use std::path::PathBuf;
use zeroize::Zeroizing;

/// Keeps desktop and Android namespaces aligned with the desktop keyring.
const SERVICE: &str = "au.net.x.hive-desktop";
/// v1 keys were generated encrypt-only (purpose 1), so nothing written with
/// them can be read back; v2 is generated with both purposes.
const KEY_ALIAS: &str = "hive-secret-key-v2";
/// GCM tag length in bits, and the IV length Android's Keystore mandates.
const GCM_TAG_BITS: jint = 128;
const GCM_IV_BYTES: usize = 12;
/// javax.crypto.Cipher mode constants.
const ENCRYPT_MODE: jint = 1;
const DECRYPT_MODE: jint = 2;

pub struct AndroidKeystoreStore {
    dir: PathBuf,
}

impl AndroidKeystoreStore {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }
    fn file_for(&self, account: &str) -> PathBuf {
        // Accounts are fixed ASCII constants ("owner-signing-key",
        // "device-token"); hash anyway so a future name cannot escape the dir.
        let digest = sha2::Sha256::digest(format!("{SERVICE}\u{0}{account}"));
        let mut name = String::from("secret-");
        for byte in &digest[..16] {
            use std::fmt::Write as _;
            let _ = write!(name, "{byte:02x}");
        }
        self.dir.join(name)
    }
}

fn jni_err(stage: &str, e: impl std::fmt::Display) -> AppError {
    let message = format!("Android Keystore {stage} failed: {e}");
    // Surface the failure in logcat (RustStdoutStderr) as well as in the
    // AppError: silently-swallowed Keystore errors cost a whole debugging
    // cycle on the 2026-10-22 pairing crash.
    eprintln!("[keystore] {message}");
    AppError::new("keystore", message)
}

/// Build a `String[]` over JNI (for the String-array setXxx builder calls).
fn string_array<'e>(
    env: &mut jni::JNIEnv<'e>,
    values: &[&str],
    what: &str,
) -> Result<JObjectArray<'e>> {
    let null = JObject::null();
    let array = env
        .new_object_array(values.len() as jsize, "java/lang/String", null)
        .map_err(|e| jni_err("string array", e))?;
    for (index, value) in values.iter().enumerate() {
        let element = env
            .new_string(value)
            .map_err(|e| jni_err("string element", e))?;
        env.set_object_array_element(&array, index as jsize, element)
            .map_err(|e| jni_err(what, e))?;
    }
    Ok(array)
}

/// Return the Keystore AES-GCM key, generating it on first use.
fn keystore_key<'e>(env: &mut jni::JNIEnv<'e>) -> Result<JObject<'e>> {
    let alias = env.new_string(KEY_ALIAS).map_err(|e| jni_err("alias", e))?;

    // KeyStore has no public no-arg constructor: it must come from
    // getInstance("AndroidKeyStore"), and load() takes a single
    // KeyStore$LoadStoreParameter (null = default).
    let provider = env
        .new_string("AndroidKeyStore")
        .map_err(|e| jni_err("provider string", e))?;
    let keystore = env
        .call_static_method(
            "java/security/KeyStore",
            "getInstance",
            "(Ljava/lang/String;)Ljava/security/KeyStore;",
            &[JValue::Object(&provider)],
        )
        .map_err(|e| jni_err("keystore getInstance", e))?
        .l()
        .map_err(|e| jni_err("keystore getInstance cast", e))?;
    env.call_method(
        &keystore,
        "load",
        "(Ljava/security/KeyStore$LoadStoreParameter;)V",
        &[JValue::Object(&JObject::null())],
    )
    .map_err(|e| jni_err("load", e))?;

    // getKey returns the java/security/Key Cipher.init needs; getEntry would
    // hand back a KeyStore$SecretKeyEntry, which Cipher rejects.
    let key = env
        .call_method(
            &keystore,
            "getKey",
            "(Ljava/lang/String;[C)Ljava/security/Key;",
            &[JValue::Object(&alias), JValue::Object(&JObject::null())],
        )
        .map_err(|e| jni_err("getKey", e))?
        .l()
        .map_err(|e| jni_err("getKey cast", e))?;
    if !key.is_null() {
        return Ok(key);
    }

    // KeyProperties.PURPOSE_ENCRYPT (1) | PURPOSE_DECRYPT (2). Encrypt alone
    // makes every decrypt fail with INCOMPATIBLE_PURPOSE.
    let builder_class = env
        .find_class("android/security/keystore/KeyGenParameterSpec$Builder")
        .map_err(|e| jni_err("builder class", e))?;
    let builder = env
        .new_object(
            &builder_class,
            "(Ljava/lang/String;I)V",
            &[JValue::Object(&alias), JValue::Int(3)],
        )
        .map_err(|e| jni_err("builder ctor", e))?;
    // Without these the key is generated with the provider-default block
    // mode and every AES/GCM/NoPadding Cipher.init fails.
    let block_modes = string_array(env, &["GCM"], "block modes")?;
    env.call_method(
        &builder,
        "setBlockModes",
        "([Ljava/lang/String;)Landroid/security/keystore/KeyGenParameterSpec$Builder;",
        &[JValue::Object(&block_modes)],
    )
    .map_err(|e| jni_err("setBlockModes", e))?;
    // KeyProperties.ENCRYPTION_PADDING_NONE is the string "NoPadding".
    let paddings = string_array(env, &["NoPadding"], "paddings")?;
    env.call_method(
        &builder,
        "setEncryptionPaddings",
        "([Ljava/lang/String;)Landroid/security/keystore/KeyGenParameterSpec$Builder;",
        &[JValue::Object(&paddings)],
    )
    .map_err(|e| jni_err("setEncryptionPaddings", e))?;
    let spec = env
        .call_method(
            &builder,
            "build",
            "()Landroid/security/keystore/KeyGenParameterSpec;",
            &[],
        )
        .map_err(|e| jni_err("builder build", e))?
        .l()
        .map_err(|e| jni_err("builder build cast", e))?;

    let algorithm = env
        .new_string(
            // KeyGenerator takes a key ALGORITHM, not a cipher
            // transformation; passing the full "AES/GCM/NoPadding" here made
            // KeyGenerator.getInstance throw NoSuchAlgorithmException for the
            // AndroidKeyStore provider (fatal on first keystore write).
            "AES",
        )
        .map_err(|e| jni_err("algorithm string", e))?;
    let keygen = env
        .call_static_method(
            "javax/crypto/KeyGenerator",
            "getInstance",
            "(Ljava/lang/String;Ljava/lang/String;)Ljavax/crypto/KeyGenerator;",
            &[JValue::Object(&algorithm), JValue::Object(&provider)],
        )
        .map_err(|e| jni_err("keygen getInstance", e))?
        .l()
        .map_err(|e| jni_err("keygen cast", e))?;
    env.call_method(
        &keygen,
        "init",
        "(Ljava/security/spec/AlgorithmParameterSpec;)V",
        &[JValue::Object(&spec)],
    )
    .map_err(|e| jni_err("keygen init", e))?;
    env.call_method(&keygen, "generateKey", "()Ljavax/crypto/SecretKey;", &[])
        .map_err(|e| jni_err("generateKey", e))?
        .l()
        .map_err(|e| jni_err("generateKey cast", e))
}

/// Attach to the JVM, get the key, and run `f` with both in one scope (the
/// JNI env borrows the JavaVM, so they must live together).
fn with_key<T>(f: impl FnOnce(&mut jni::JNIEnv<'_>, &JObject<'_>) -> Result<T>) -> Result<T> {
    let ctx = ndk_context::android_context();
    // Safety: tao initialised this context from JNI on the first activity
    // create, before any command can run (see tao's ndk_glue). Both pointers
    // are the JVM and the Activity context handed to us by the runtime.
    let vm = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) }.map_err(|e| jni_err("JavaVM", e))?;
    let mut env = vm
        .attach_current_thread()
        .map_err(|e| jni_err("attach", e))?;
    let result = keystore_key(&mut env).and_then(|key| f(&mut env, &key));
    // A failed JNI call leaves its Java exception pending, and Android kills
    // the app when the thread returns with one. Log it and clear it so the
    // caller gets an ordinary error instead.
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_describe();
        let _ = env.exception_clear();
    }
    result
}

fn cipher_in<'e>(
    env: &mut jni::JNIEnv<'e>,
    mode: jint,
    key: &JObject<'_>,
    iv: Option<&[u8]>,
) -> Result<JObject<'e>> {
    let algorithm = env
        .new_string("AES/GCM/NoPadding")
        .map_err(|e| jni_err("cipher algorithm", e))?;
    // No provider argument: "AndroidKeyStore" offers no Cipher. A Keystore
    // key passed to init() routes the default Cipher to the Keystore.
    let cipher = env
        .call_static_method(
            "javax/crypto/Cipher",
            "getInstance",
            "(Ljava/lang/String;)Ljavax/crypto/Cipher;",
            &[JValue::Object(&algorithm)],
        )
        .map_err(|e| jni_err("cipher getInstance", e))?
        .l()
        .map_err(|e| jni_err("cipher cast", e))?;
    match iv {
        None => {
            env.call_method(
                &cipher,
                "init",
                "(ILjava/security/Key;)V",
                &[JValue::Int(mode), JValue::Object(key)],
            )
            .map_err(|e| jni_err("cipher init", e))?;
        }
        Some(iv) => {
            let iv_arr = env
                .byte_array_from_slice(iv)
                .map_err(|e| jni_err("iv array", e))?;
            let spec_class = env
                .find_class("javax/crypto/spec/GCMParameterSpec")
                .map_err(|e| jni_err("gcm spec class", e))?;
            let spec = env
                .new_object(
                    &spec_class,
                    "(I[B)V",
                    &[JValue::Int(GCM_TAG_BITS), JValue::Object(&iv_arr)],
                )
                .map_err(|e| jni_err("gcm spec ctor", e))?;
            env.call_method(
                &cipher,
                "init",
                "(ILjava/security/Key;Ljava/security/spec/AlgorithmParameterSpec;)V",
                &[
                    JValue::Int(mode),
                    JValue::Object(key),
                    JValue::Object(&spec),
                ],
            )
            .map_err(|e| jni_err("cipher init with iv", e))?;
        }
    }
    Ok(cipher)
}

impl SecretStore for AndroidKeystoreStore {
    fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>> {
        let path = self.file_for(account);
        let raw = match std::fs::read(&path) {
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(AppError::storage(e)),
        };
        let text =
            String::from_utf8(raw).map_err(|_| AppError::storage("secret file is not UTF-8"))?;
        let (iv_b64, ct_b64) = text
            .split_once('.')
            .ok_or_else(|| AppError::storage("secret file is malformed"))?;
        let iv = B64
            .decode(iv_b64)
            .map_err(|_| AppError::storage("secret iv is not base64"))?;
        let ct = B64
            .decode(ct_b64)
            .map_err(|_| AppError::storage("secret ciphertext is not base64"))?;
        if iv.len() != GCM_IV_BYTES {
            return Err(AppError::storage("secret iv has the wrong length"));
        }
        let plain = with_key(|env, key| {
            let cipher = cipher_in(env, DECRYPT_MODE, key, Some(&iv))?;
            let input = env
                .byte_array_from_slice(&ct)
                .map_err(|e| jni_err("ct array", e))?;
            let out = env
                .call_method(&cipher, "doFinal", "([B)[B", &[JValue::Object(&input)])
                .map_err(|e| jni_err("decrypt doFinal", e))?
                .l()
                .map_err(|e| jni_err("decrypt cast", e))?;
            env.convert_byte_array(JByteArray::from(out))
                .map_err(|e| jni_err("read plaintext", e))
        })?;
        Ok(Some(Zeroizing::new(
            String::from_utf8(plain).map_err(|_| AppError::storage("secret is not UTF-8"))?,
        )))
    }

    fn set(&self, account: &str, secret: &str) -> Result<()> {
        let body = with_key(|env, key| {
            let cipher = cipher_in(env, ENCRYPT_MODE, key, None)?;
            let input = env
                .byte_array_from_slice(secret.as_bytes())
                .map_err(|e| jni_err("input array", e))?;
            let ct = env
                .call_method(&cipher, "doFinal", "([B)[B", &[JValue::Object(&input)])
                .map_err(|e| jni_err("encrypt doFinal", e))?
                .l()
                .map_err(|e| jni_err("encrypt cast", e))?;
            let iv = env
                .call_method(&cipher, "getIV", "()[B", &[])
                .map_err(|e| jni_err("getIV", e))?
                .l()
                .map_err(|e| jni_err("getIV cast", e))?;
            let ct_bytes = env
                .convert_byte_array(JByteArray::from(ct))
                .map_err(|e| jni_err("read ciphertext", e))?;
            let iv_bytes = env
                .convert_byte_array(JByteArray::from(iv))
                .map_err(|e| jni_err("read iv", e))?;
            if iv_bytes.len() != GCM_IV_BYTES {
                return Err(AppError::storage("unexpected iv length from the Keystore"));
            }
            Ok(format!(
                "{}.{}",
                B64.encode(&iv_bytes),
                B64.encode(&ct_bytes)
            ))
        })?;
        let path = self.file_for(account);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(AppError::storage)?;
        }
        std::fs::write(&path, body).map_err(AppError::storage)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
                .map_err(AppError::storage)?;
        }
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<()> {
        match std::fs::remove_file(self.file_for(account)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(AppError::storage(e)),
        }
    }
}
