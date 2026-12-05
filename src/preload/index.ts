import { contextBridge, ipcRenderer } from "electron";
import type { DesktopApi, DesktopEvent } from "@shared/contracts";
import { ipcChannels } from "@shared/ipc";

const api: DesktopApi = {
  platform: process.platform,
  memory: {
    read: (id) => ipcRenderer.invoke(ipcChannels.memoryRead, id),
    update: (id, input) => ipcRenderer.invoke(ipcChannels.memoryUpdate, id, input),
  },
  app: {
    bootstrap: () => ipcRenderer.invoke(ipcChannels.bootstrap),
    copyText: (text) => ipcRenderer.invoke(ipcChannels.copyText, text),
    openDataFolder: () => ipcRenderer.invoke(ipcChannels.openDataFolder),
    backup: () => ipcRenderer.invoke(ipcChannels.backup),
    exportDataBackup: () => ipcRenderer.invoke(ipcChannels.exportDataBackup),
    getSettings: () => ipcRenderer.invoke(ipcChannels.getSettings),
    updateSettings: (settings) => ipcRenderer.invoke(ipcChannels.updateSettings, settings),
    getUpdateState: () => ipcRenderer.invoke(ipcChannels.getUpdateState),
    checkForUpdates: () => ipcRenderer.invoke(ipcChannels.checkForUpdates),
    dismissUpdateNotice: () => ipcRenderer.invoke(ipcChannels.dismissUpdateNotice),
    openUpdateRelease: () => ipcRenderer.invoke(ipcChannels.openUpdateRelease),
  },
  coworkers: {
    list: () => ipcRenderer.invoke(ipcChannels.coworkersList),
    create: (input) => ipcRenderer.invoke(ipcChannels.coworkersCreate, input),
    update: (id, input) => ipcRenderer.invoke(ipcChannels.coworkersUpdate, id, input),
    remove: (id) => ipcRenderer.invoke(ipcChannels.coworkersRemove, id),
  },
  computer: {
    getState: () => ipcRenderer.invoke(ipcChannels.computerState),
    getSettings: () => ipcRenderer.invoke(ipcChannels.computerSettings),
    updateSettings: (patch) => ipcRenderer.invoke(ipcChannels.computerUpdateSettings, patch),
    setCredential: (provider, apiKey) =>
      ipcRenderer.invoke(ipcChannels.computerSetCredential, provider, apiKey),
    test: (provider, apiKey, bridgeUrl) =>
      ipcRenderer.invoke(ipcChannels.computerTest, provider, apiKey, bridgeUrl),
    start: () => ipcRenderer.invoke(ipcChannels.computerStart),
    stop: () => ipcRenderer.invoke(ipcChannels.computerStop),
    restart: () => ipcRenderer.invoke(ipcChannels.computerRestart),
    destroy: (provider) => ipcRenderer.invoke(ipcChannels.computerDestroy, provider),
    connectDesktop: () => ipcRenderer.invoke(ipcChannels.computerConnectDesktop),
    takeControl: () => ipcRenderer.invoke(ipcChannels.computerTakeControl),
    releaseControl: () => ipcRenderer.invoke(ipcChannels.computerReleaseControl),
    execute: (command) => ipcRenderer.invoke(ipcChannels.computerExecute, command),
    listFiles: (path) => ipcRenderer.invoke(ipcChannels.computerListFiles, path),
    upload: () => ipcRenderer.invoke(ipcChannels.computerUpload),
    download: (path) => ipcRenderer.invoke(ipcChannels.computerDownload, path),
  },
  browser: {
    clearProfile: (coworkerId) =>
      ipcRenderer.invoke(ipcChannels.browserClearProfile, coworkerId),
  },
  files: {
    list: (id, ref) => ipcRenderer.invoke(ipcChannels.filesList, id, ref),
    preview: (id, ref) => ipcRenderer.invoke(ipcChannels.filesPreview, id, ref),
    open: (id, ref) => ipcRenderer.invoke(ipcChannels.filesOpen, id, ref),
    reveal: (id, ref) => ipcRenderer.invoke(ipcChannels.filesReveal, id, ref),
    download: (id, ref) => ipcRenderer.invoke(ipcChannels.filesDownload, id, ref),
    zip: (id, ref) => ipcRenderer.invoke(ipcChannels.filesZip, id, ref),
    prepareDelete: (id, refs) => ipcRenderer.invoke(ipcChannels.filesPrepareDelete, id, refs),
    delete: (id, token, confirmed) => ipcRenderer.invoke(ipcChannels.filesDelete, id, token, confirmed),
    roots: id => ipcRenderer.invoke(ipcChannels.filesRoots, id),
  },
  folders: {
    pick: () => ipcRenderer.invoke(ipcChannels.foldersPick),
    reveal: (coworkerId, path) =>
      ipcRenderer.invoke(ipcChannels.foldersReveal, coworkerId, path),
  },
  conversations: {
    list: (coworkerId) => ipcRenderer.invoke(ipcChannels.conversationsList, coworkerId),
    search: (coworkerId, query) =>
      ipcRenderer.invoke(ipcChannels.conversationsSearch, coworkerId, query),
    create: (input) => ipcRenderer.invoke(ipcChannels.conversationsCreate, input),
    update: (id, input) =>
      ipcRenderer.invoke(ipcChannels.conversationsUpdate, id, input),
    remove: (id) => ipcRenderer.invoke(ipcChannels.conversationsRemove, id),
    archive: (id) => ipcRenderer.invoke(ipcChannels.conversationsArchive, id),
    restore: (id) => ipcRenderer.invoke(ipcChannels.conversationsRestore, id),
    send: (input) => ipcRenderer.invoke(ipcChannels.conversationsSend, input),
    continueDiscussion: (id) =>
      ipcRenderer.invoke(ipcChannels.conversationsContinueDiscussion, id),
    stopDiscussion: (id) =>
      ipcRenderer.invoke(ipcChannels.conversationsStopDiscussion, id),
  },
  tasks: {
    list: (coworkerId) => ipcRenderer.invoke(ipcChannels.tasksList, coworkerId),
    create: (input) => ipcRenderer.invoke(ipcChannels.tasksCreate, input),
    cancel: (id) => ipcRenderer.invoke(ipcChannels.tasksCancel, id),
  },
  messages: {
    list: (coworkerId, taskId) =>
      ipcRenderer.invoke(ipcChannels.messagesList, coworkerId, taskId),
    listConversation: (conversationId) =>
      ipcRenderer.invoke(ipcChannels.messagesListConversation, conversationId),
    listConversationToolCalls: (conversationId) =>
      ipcRenderer.invoke(ipcChannels.messagesListConversationToolCalls, conversationId),
  },
  approvals: {
    list: (status) => ipcRenderer.invoke(ipcChannels.approvalsList, status),
    decide: (input) => ipcRenderer.invoke(ipcChannels.approvalsDecide, input),
  },
  artifacts: {
    status: (id) => ipcRenderer.invoke(ipcChannels.artifactsStatus, id),
    open: (id) => ipcRenderer.invoke(ipcChannels.artifactsOpen, id),
    download: (id) => ipcRenderer.invoke(ipcChannels.artifactsDownload, id),
    remove: (id) => ipcRenderer.invoke(ipcChannels.artifactsRemove, id),
  },
  imageAttachments: {
    read: (id) => ipcRenderer.invoke(ipcChannels.imageAttachmentsRead, id),
  },
  messageImages: {
    read: (setId, index) => ipcRenderer.invoke(ipcChannels.messageImagesRead, setId, index),
  },
  schedules: {
    list: () => ipcRenderer.invoke(ipcChannels.schedulesList),
    create: (input) => ipcRenderer.invoke(ipcChannels.schedulesCreate, input),
    update: (id, input) => ipcRenderer.invoke(ipcChannels.schedulesUpdate, id, input),
    remove: (id) => ipcRenderer.invoke(ipcChannels.schedulesRemove, id),
    runNow: (id) => ipcRenderer.invoke(ipcChannels.schedulesRunNow, id),
  },
  activity: {
    list: (limit) => ipcRenderer.invoke(ipcChannels.activityList, limit),
  },
  diagnostics: {
    listProviderErrors: (limit) =>
      ipcRenderer.invoke(ipcChannels.diagnosticsProviderErrorsList, limit),
    copyProviderReport: () => ipcRenderer.invoke(ipcChannels.diagnosticsProviderReportCopy),
    exportSupportBundle: () => ipcRenderer.invoke(ipcChannels.diagnosticsSupportBundleExport),
  },
  integrations: {
    list: () => ipcRenderer.invoke(ipcChannels.integrationsList),
    configureEmail: (input) =>
      ipcRenderer.invoke(ipcChannels.integrationsConfigureEmail, input),
    configureModel: (input) =>
      ipcRenderer.invoke(ipcChannels.integrationsConfigureModel, input),
    addModelEndpoint: (input) =>
      ipcRenderer.invoke(ipcChannels.integrationsAddModelEndpoint, input),
    removeModelEndpoint: (id) =>
      ipcRenderer.invoke(ipcChannels.integrationsRemoveModelEndpoint, id),
    listModels: (provider) =>
      ipcRenderer.invoke(ipcChannels.integrationsListModels, provider),
    modelCapabilities: (provider, modelId) =>
      ipcRenderer.invoke(ipcChannels.integrationsModelCapabilities, provider, modelId),
    credentialStatus: (key) =>
      ipcRenderer.invoke(ipcChannels.integrationsCredentialStatus, key),
    removeCredential: (key) =>
      ipcRenderer.invoke(ipcChannels.integrationsRemoveCredential, key),
    disconnectModel: (provider) =>
      ipcRenderer.invoke(ipcChannels.integrationsDisconnectModel, provider),
    configureWebSearch: (input) =>
      ipcRenderer.invoke(ipcChannels.integrationsConfigureWebSearch, input),
    disconnectWebSearch: (provider) =>
      ipcRenderer.invoke(ipcChannels.integrationsDisconnectWebSearch, provider),
    configureTelegram: (input) =>
      ipcRenderer.invoke(ipcChannels.integrationsConfigureTelegram, input),
    telegramStatus: () => ipcRenderer.invoke(ipcChannels.integrationsTelegramStatus),
    unpairTelegram: (integrationId) => ipcRenderer.invoke(ipcChannels.integrationsUnpairTelegram, integrationId),
    disconnectTelegram: (integrationId) =>
      ipcRenderer.invoke(ipcChannels.integrationsDisconnectTelegram, integrationId),
    configureDiscord: (input) =>
      ipcRenderer.invoke(ipcChannels.integrationsConfigureDiscord, input),
    discordStatus: () => ipcRenderer.invoke(ipcChannels.integrationsDiscordStatus),
    unpairDiscord: (integrationId) => ipcRenderer.invoke(ipcChannels.integrationsUnpairDiscord, integrationId),
    disconnectDiscord: (integrationId) =>
      ipcRenderer.invoke(ipcChannels.integrationsDisconnectDiscord, integrationId),
  },
  skills: {
    list: () => ipcRenderer.invoke(ipcChannels.skillsList),
    installFromUrl: (url, coworkerId) =>
      ipcRenderer.invoke(ipcChannels.skillsInstallFromUrl, { url, coworkerId }),
    installFromContent: (content, coworkerId) =>
      ipcRenderer.invoke(ipcChannels.skillsInstallFromContent, { content, coworkerId }),
    installFromPackage: (fileName, dataBase64, coworkerId) =>
      ipcRenderer.invoke(ipcChannels.skillsInstallFromPackage, {
        fileName,
        dataBase64,
        coworkerId,
      }),
    remove: (id) => ipcRenderer.invoke(ipcChannels.skillsRemove, id),
  },
  agents: {
    snapshot: () => ipcRenderer.invoke(ipcChannels.agentsSnapshot),
    run: (request) => ipcRenderer.invoke(ipcChannels.agentsRun, request),
    abort: (coworkerId, runId) =>
      ipcRenderer.invoke(ipcChannels.agentsAbort, coworkerId, runId),
  },
  events: {
    subscribe: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: DesktopEvent) => listener(payload);
      ipcRenderer.on(ipcChannels.event, wrapped);
      return () => ipcRenderer.removeListener(ipcChannels.event, wrapped);
    },
  },
};

contextBridge.exposeInMainWorld("coworker", api);
