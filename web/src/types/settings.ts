export interface AppSettings {
  orchestratorApiKey: string;
  strataApiUrl: string;
  strataApiKey: string;
  openOnStartup: 'chats_list' | 'last_chat';
}

export const defaultSettings: AppSettings = {
  orchestratorApiKey: '',
  strataApiUrl: '',
  strataApiKey: '',
  openOnStartup: 'chats_list',
};