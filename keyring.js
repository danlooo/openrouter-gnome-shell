// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 danlooo

import Secret from 'gi://Secret?version=1';

const SCHEMA = new Secret.Schema(
    'org.gnome.shell.extensions.openrouter',
    Secret.SchemaFlags.NONE,
    {uuid: Secret.SchemaAttributeType.STRING});

const ATTRIBUTES = {uuid: 'openrouter@danlooo.github.io'};
const LABEL = 'OpenRouter Usage management API key';

function storeError() {
    return new Error('GNOME Keyring refused to store the key');
}

function clearError() {
    return new Error('GNOME Keyring refused to clear the key');
}

export function lookupSecretSync() {
    return Secret.password_lookup_sync(SCHEMA, ATTRIBUTES, null) ?? '';
}

export function storeSecretSync(password) {
    const stored = Secret.password_store_sync(
        SCHEMA, ATTRIBUTES, Secret.COLLECTION_DEFAULT, LABEL, password, null);
    if (!stored)
        throw storeError();
}

export function clearSecretSync() {
    const cleared = Secret.password_clear_sync(SCHEMA, ATTRIBUTES, null);
    if (!cleared)
        throw clearError();
}

export function lookupSecret() {
    return new Promise((resolve, reject) => {
        Secret.password_lookup(SCHEMA, ATTRIBUTES, null, (source, result) => {
            try {
                resolve(Secret.password_lookup_finish(result) ?? '');
            } catch (error) {
                reject(error);
            }
        });
    });
}

export function storeSecret(password) {
    return new Promise((resolve, reject) => {
        Secret.password_store(
            SCHEMA, ATTRIBUTES, Secret.COLLECTION_DEFAULT, LABEL, password, null,
            (source, result) => {
                try {
                    if (Secret.password_store_finish(result))
                        resolve();
                    else
                        reject(storeError());
                } catch (error) {
                    reject(error);
                }
            });
    });
}

export function clearSecret() {
    return new Promise((resolve, reject) => {
        Secret.password_clear(SCHEMA, ATTRIBUTES, null, (source, result) => {
            try {
                if (Secret.password_clear_finish(result))
                    resolve();
                else
                    reject(clearError());
            } catch (error) {
                reject(error);
            }
        });
    });
}
