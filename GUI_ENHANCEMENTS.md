# LocalOrchestrator GUI Enhancements

## Overview

The LocalOrchestrator GUI has been enhanced with a modern, multi-page architecture featuring offline support, PWA capabilities, and improved user experience.

## New Features

### 1. Multi-Page Navigation
- **Chats Page** (`/chats`): View all conversations with conversation list
- **Chat View** (`/chats/:id`): Individual conversation view with message history
- **Settings Page** (`/settings`): Configure orchestrator and Strata API settings
- **Plugins Page** (`/plugins`): Placeholder for future plugin integrations

### 2. Shared Layout Components
- **Sidebar**: Collapsible navigation sidebar (auto-collapses on mobile)
- **Header**: Shared status bar showing VRAM usage and RC connection status
- **Layout**: Responsive layout wrapper used across all pages

### 3. Offline Support
- **Offline Detection**: Automatically detects when the service is unavailable
- **Offline Screen**: Shows cached conversations and allows access to settings
- **Local Storage**: Conversations and settings persist locally using Redux Persist

### 4. State Management (Redux)
- **Settings Slice**: Manages orchestrator API key, Strata configuration, and startup preferences
- **Conversations Slice**: Handles chat conversation storage and management
- **UI Slice**: Controls sidebar state and offline status

### 5. PWA (Progressive Web App)
- **Installable**: Can be installed to home screen on mobile and desktop
- **Offline Capable**: Service worker caches assets for offline use
- **App Manifest**: Configured with app name, icons, and theme colors

### 6. Settings Configuration
Users can configure:
- **Orchestrator API Key**: Authentication token for the orchestrator service
- **Strata Configuration**: API URL and API key for Strata LLM service
- **Startup Preferences**: Choose between "Chats list" or "Last chat" on startup

### 7. Conversation Management
- Create new conversations
- View conversation history
- Auto-generated titles from first message
- Delete conversations
- Persistent storage across sessions

## Architecture

### File Structure
```
web/src/
├── components/
│   ├── Layout/          # Main layout wrapper
│   ├── Sidebar/         # Navigation sidebar
│   ├── Header/          # Status header
│   └── OfflineScreen/   # Offline fallback UI
├── pages/
│   ├── ChatList/        # Conversation list page
│   ├── ChatView/        # Individual chat page
│   ├── Settings/        # Settings page with sections
│   ├── Plugins/         # Plugins placeholder page
│   └── NotFound/        # 404 page
├── store/
│   ├── slices/          # Redux slices
│   └── index.ts         # Store configuration
├── hooks/
│   ├── useSettings.ts
│   ├── useConversations.ts
│   └── useOnlineStatus.ts
├── types/
│   ├── settings.ts
│   ├── conversation.ts
│   └── plugin.ts
└── router/
    └── index.tsx        # React Router configuration
```

### Dependencies Added
- `react-router-dom`: Client-side routing
- `@reduxjs/toolkit`: State management
- `react-redux`: React bindings for Redux
- `redux-persist`: Local storage persistence
- `vite-plugin-pwa`: PWA support and service worker generation

## Usage

### Development
```bash
# Start development server
npm run dev:web

# Start backend server
npm run dev:server
```

### Production Build
```bash
# Build both server and web
npm run build

# Start production server
npm start
```

### PWA Installation
1. Open the app in a modern browser (Chrome, Edge, Safari)
2. Look for the "Install" prompt or menu option
3. Click "Install" to add to home screen/desktop
4. App will work offline with cached conversations

## Configuration

### Environment Variables
Create a `.env` file in the project root:
```env
ORCH_AUTH_TOKEN=your_orchestrator_token_here
STRATA_API_KEY=your_strata_api_key_here
```

### Config File
Edit `config/config.yaml` for server configuration including:
- Server host and port
- RemoteControl connection settings
- Strata service configuration
- ComfyUI integration settings
- VRAM management parameters

## Future Enhancements

### Plugin System (Planned)
The architecture is prepared for a plugin system that will allow:
- Custom tools and integrations
- Host machine actions (e.g., "fetch web content by URL")
- Extended functionality through plugins

### Additional Features
- Conversation search and filtering
- Export/import conversations
- Multiple chat sessions
- Message editing and regeneration
- Custom themes
- Keyboard shortcuts

## Migration Notes

### Breaking Changes
- The old single-page chat interface has been replaced with a multi-page structure
- Token-based authentication is now handled through the Settings page
- Conversations are now stored locally in Redux state

### Backward Compatibility
- Existing token storage (`lo_token` in localStorage) still works
- API endpoints remain unchanged
- Server-side code is unaffected by these changes

## Troubleshooting

### Offline Mode Not Working
- Check browser console for service worker registration errors
- Ensure HTTPS or localhost (required for service workers)
- Clear browser cache and reload

### Conversations Not Persisting
- Check if localStorage/IndexedDB is available
- Verify Redux Persist is properly configured
- Check browser privacy settings (incognito mode may block storage)

### PWA Installation Fails
- Ensure manifest.json is accessible
- Verify icons are present and valid
- Check that the site is served over HTTPS

## Support

For issues or questions:
1. Check the browser console for errors
2. Verify all dependencies are installed
3. Ensure the backend server is running
4. Check network connectivity for API calls