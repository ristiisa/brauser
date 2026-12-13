// Tool definitions exposed over MCP. Executed by the Chrome extension.
const tabId = { type: 'number', description: 'Tab id from tabs_context. Omit to use the active tab of the MCP tab group.' };

export const TOOLS = [
  {
    name: 'tabs_context',
    description: 'List the tabs in the MCP tab group (the tabs this server may control). Call first. Set createIfEmpty to open a tab when the group is empty.',
    inputSchema: { type: 'object', properties: { createIfEmpty: { type: 'boolean' } } },
  },
  {
    name: 'tabs_create',
    description: 'Open a new tab in the MCP tab group and return its id.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
  },
  {
    name: 'tabs_close',
    description: 'Close a tab of the MCP tab group.',
    inputSchema: { type: 'object', properties: { tabId }, required: ['tabId'] },
  },
  {
    name: 'navigate',
    description: 'Navigate a tab to a URL, or "back" / "forward" in history. Waits for the page to load.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' }, tabId }, required: ['url'] },
  },
  {
    name: 'read_page',
    description: 'Accessibility-style tree of the page. Interactive elements get [ref_N] ids usable with computer/form_input/scroll_to.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId,
        filter: { type: 'string', enum: ['all', 'interactive'], description: 'interactive = only clickable/typable elements' },
        depth: { type: 'number', description: 'Max tree depth (default 15)' },
        ref_id: { type: 'string', description: 'Only the subtree of this ref' },
        max_chars: { type: 'number', description: 'Output limit (default 50000)' },
      },
    },
  },
  {
    name: 'find',
    description: 'Find elements whose role, name or text contains the query (case-insensitive). Returns up to 20 refs.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, tabId }, required: ['query'] },
  },
  {
    name: 'get_page_text',
    description: 'Visible text of the page (article/main first, else body).',
    inputSchema: { type: 'object', properties: { tabId, max_chars: { type: 'number' } } },
  },
  {
    name: 'computer',
    description:
      'Mouse/keyboard on the page and screenshots. Coordinates are CSS pixels of the viewport, the same frame as the screenshot. ' +
      'Actions: left_click, right_click, double_click, triple_click, hover (coordinate or ref), type (text), key (space-separated keys, e.g. "Enter", "ctrl+a"), ' +
      'scroll (coordinate, scroll_direction, scroll_amount), scroll_to (ref), left_click_drag (start_coordinate -> coordinate), screenshot, zoom (region), wait (duration seconds).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['left_click', 'right_click', 'double_click', 'triple_click', 'hover', 'type', 'key', 'scroll', 'scroll_to',
            'left_click_drag', 'screenshot', 'zoom', 'wait'],
        },
        coordinate: { type: 'array', items: { type: 'number' }, description: '[x, y]' },
        start_coordinate: { type: 'array', items: { type: 'number' } },
        ref: { type: 'string' },
        text: { type: 'string' },
        modifiers: { type: 'string', description: 'e.g. "ctrl", "shift", "ctrl+shift"' },
        scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        scroll_amount: { type: 'number' },
        region: { type: 'array', items: { type: 'number' }, description: '[x0, y0, x1, y1] for zoom' },
        duration: { type: 'number' },
        repeat: { type: 'number', description: 'Repeat count for key' },
        tabId,
      },
      required: ['action'],
    },
  },
  {
    name: 'form_input',
    description: 'Set the value of an input/textarea/select/checkbox/contenteditable by ref.',
    inputSchema: {
      type: 'object',
      properties: { ref: { type: 'string' }, value: { description: 'string, number or boolean' }, tabId },
      required: ['ref', 'value'],
    },
  },
  {
    name: 'javascript_tool',
    description: 'Evaluate JavaScript in the page (top-level await allowed). The value of the last expression is returned as JSON.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, tabId }, required: ['text'] },
  },
  {
    name: 'read_console_messages',
    description: 'Console messages of the tab collected since the tab was first used by this server.',
    inputSchema: {
      type: 'object',
      properties: { tabId, onlyErrors: { type: 'boolean' }, pattern: { type: 'string' }, limit: { type: 'number' }, clear: { type: 'boolean' } },
    },
  },
  {
    name: 'read_network_requests',
    description: 'Network requests of the tab collected since the tab was first used, or the response body of one request by requestId.',
    inputSchema: {
      type: 'object',
      properties: { tabId, urlPattern: { type: 'string' }, limit: { type: 'number' }, requestId: { type: 'string' }, clear: { type: 'boolean' } },
    },
  },
  {
    name: 'resize_window',
    description: 'Resize the browser window of the tab.',
    inputSchema: { type: 'object', properties: { width: { type: 'number' }, height: { type: 'number' }, tabId }, required: ['width', 'height'] },
  },
  {
    name: 'file_upload',
    description: 'Set files of an <input type=file> by ref. Paths are absolute paths on this computer.',
    inputSchema: {
      type: 'object',
      properties: { ref: { type: 'string' }, paths: { type: 'array', items: { type: 'string' } }, tabId },
      required: ['ref', 'paths'],
    },
  },
];
