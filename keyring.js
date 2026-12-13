// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 danlooo

const SCHEMA_ID = 'org.gnome.shell.extensions.openrouter';
const ATTRIBUTES = {uuid: 'openrouter@danlooo.github.io'};
const LABEL = 'OpenRouter Usage management API key';

// GNOME Keyring is optional: the extension is still useful for showing an
// error and the key can be added later. Import libsecret lazily so a missing
// typelib or Secret Service does not break loading the extension itself.
let Secret = null;
let schema = null;
let loadError = null;

try {
    Secret = (await import('gi://Secret?version=1')).default;
    schema = new Secret.Schema(
        SCHEMA_ID, Secret.SchemaFlags.NONE,
        {uuid: Secret.SchemaAttributeType.STRING});
} catch (error) {
    loadError = error;
}

export class KeyringUnavailableError extends Error {
    constructor(message) {
        super(message);
        this.name = 'KeyringUnavailableError';
    }
}

function requireSecret() {
    if (Secret && schema)
        return Secret;

    const reason = loadError?.message ? `: ${loadError.message}` : '';
    throw new KeyringUnavailableError(
        `GNOME Keyring (libsecret) is not available${reason}`);
}

function mapError(action, error) {
    if (error instanceof KeyringUnavailableError)
        return error;

    const text = error?.message ?? String(error);
    if (/org\.freedesktop\.secrets|ServiceUnknown|secret service/i.test(text)) {
        return new KeyringUnavailableError(
            `The Secret Service is not running; cannot ${action} the key`);
    }

    return error;
}

function storeError() {
    return new Error('GNOME Keyring refused to store the key');
}

function clearError() {
    return new Error('GNOME Keyring refused to clear the key');
}

export function lookupSecretSync() {
    const secret = requireSecret();
    try {
        return secret.password_lookup_sync(schema, ATTRIBUTES, null) ?? '';
    } catch (error) {
        throw mapError('read', error);
    }
}

export function storeSecretSync(password) {
    const secret = requireSecret();
    try {
        const stored = secret.password_store_sync(
            schema, ATTRIBUTES, secret.COLLECTION_DEFAULT, LABEL, password, null);
        if (!stored)
            throw storeError();
    } catch (error) {
        throw mapError('store', error);
    }
}

export function clearSecretSync() {
    const secret = requireSecret();
    try {
        const cleared = secret.password_clear_sync(schema, ATTRIBUTES, null);
        if (!cleared)
            throw clearError();
    } catch (error) {
        throw mapError('clear', error);
    }
}

export function lookupSecret() {
    let secret;
    try {
        secret = requireSecret();
    } catch (error) {
        return Promise.reject(error);
    }

    return new Promise((resolve, reject) => {
        secret.password_lookup(schema, ATTRIBUTES, null, (source, result) => {
            try {
                resolve(secret.password_lookup_finish(result) ?? '');
            } catch (error) {
                reject(mapError('read', error));
            }
        });
    });
}

export function storeSecret(password) {
    let secret;
    try {
        secret = requireSecret();
    } catch (error) {
        return Promise.reject(error);
    }

    return new Promise((resolve, reject) => {
        secret.password_store(
            schema, ATTRIBUTES, secret.COLLECTION_DEFAULT, LABEL, password, null,
            (source, result) => {
                try {
                    if (secret.password_store_finish(result))
                        resolve();
                    else
                        reject(storeError());
                } catch (error) {
                    reject(mapError('store', error));
                }
            });
    });
}

export function clearSecret() {
    let secret;
    try {
        secret = requireSecret();
    } catch (error) {
        return Promise.reject(error);
    }

    return new Promise((resolve, reject) => {
        secret.password_clear(schema, ATTRIBUTES, null, (source, result) => {
            try {
                if (secret.password_clear_finish(result))
                    resolve();
                else
                    reject(clearError());
            } catch (error) {
                reject(mapError('clear', error));
            }
        });
    });
}
