export interface AppSettings {
  strataApiUrl: string;
  strataApiKey: string;
  openOnStartup: 'chats_list' | 'last_chat';
}

export const defaultSettings: AppSettings = {
  strataApiUrl: '',
  strataApiKey: '',
  openOnStartup: 'chats_list',
};