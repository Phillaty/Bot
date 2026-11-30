const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');

let firebase;
let configurationWarningShown = false;

function getFirebase() {
    if (firebase) return firebase;

    const groupIds = getConfiguredGroupIds();
    const credentialsPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();

    if (!groupIds.length || !credentialsPath) {
        if (!configurationWarningShown) {
            console.warn('[attendance] Arquivamento desativado: configure ATTENDANCE_GROUP_IDS (ou ATTENDANCE_GROUP_ID) e FIREBASE_SERVICE_ACCOUNT_PATH.');
            configurationWarningShown = true;
        }
        return null;
    }

    const resolvedCredentialsPath = path.resolve(process.cwd(), credentialsPath);
    if (!fs.existsSync(resolvedCredentialsPath)) {
        throw new Error(`Arquivo de credenciais Firebase não encontrado: ${resolvedCredentialsPath}`);
    }

    const serviceAccount = JSON.parse(fs.readFileSync(resolvedCredentialsPath, 'utf8'));
    if (!admin.apps.length) {
        admin.initializeApp({
            credential: admin.credential.cert(serviceAccount)
        });
    }

    firebase = {
        groupIds,
        db: admin.firestore(),
        Timestamp: admin.firestore.Timestamp
    };

    console.log(`[attendance] Arquivamento de textos habilitado para ${groupIds.length} grupo(s).`);
    return firebase;
}

function getConfiguredGroupIds() {
    const configuredIds = process.env.ATTENDANCE_GROUP_IDS?.trim();
    const groupIds = configuredIds
        ? configuredIds.split(',').map(groupId => groupId.trim())
        : [process.env.ATTENDANCE_GROUP_ID?.trim()];

    return [...new Set(groupIds.filter(Boolean))];
}

function getText(message) {
    let content = message?.message;
    if (content?.ephemeralMessage?.message) content = content.ephemeralMessage.message;
    if (content?.conversation) return content.conversation.trim();
    if (content?.extendedTextMessage?.text) return content.extendedTextMessage.text.trim();
    if (content?.imageMessage?.caption) return content.imageMessage.caption.trim();
    return '';
}

function hash(value) {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function messageDate(message) {
    const seconds = Number(message.messageTimestamp);
    return Number.isFinite(seconds) && seconds > 0
        ? new Date(seconds * 1000)
        : new Date();
}

async function captureAttendanceMessage(message) {
    if (!message?.message || message.key?.fromMe || !message.key?.id) return;

    const groupId = message.key.remoteJid;
    if (!groupId?.endsWith('@g.us')) return;

    if (!getConfiguredGroupIds().includes(groupId)) return;

    const text = getText(message);
    if (!text || text.startsWith('.')) return;

    const config = getFirebase();
    if (!config) return;

    const senderId = message.key.participant || message.key.remoteJid;
    const messageId = message.key.id;
    const messageRef = config.db
        .collection('attendanceMessages')
        .doc(hash(`${groupId}\n${messageId}`));

    try {
        await messageRef.create({
            groupId,
            senderId,
            whatsappMessageId: messageId,
            messageType: 'text',
            text,
            createdAt: config.Timestamp.fromDate(messageDate(message))
        });
    } catch (error) {
        if (error.code === 'already-exists' || error.code === 6) return;
        throw error;
    }
}

module.exports = { captureAttendanceMessage, getConfiguredGroupIds, getText };
