import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

/**
 * The phone's page as one file, with its script and styles written into it. ngrok's free plan puts
 * its notice in front of every file a browser asks for until its cookie is there, and a phone that
 * did not keep the cookie got the notice in place of the script: a white screen (2026-12-30).
 */
const oneFile = {
  name: 'one-file',
  enforce: 'post',
  generateBundle(_, bundle) {
    const page = bundle['phone.html'];
    const files = Object.values(bundle).filter((file) => file !== page);
    const styles = files.filter((file) => file.fileName.endsWith('.css')).map((file) => file.source).join('\n');
    const scripts = files.filter((file) => file.type === 'chunk');
    if (scripts.length !== 1 || files.length !== scripts.length + files.filter((file) => file.fileName.endsWith('.css')).length) {
      this.error(`The phone's page is to be one file, and these are left over: ${files.map((file) => file.fileName).join(', ')}`);
    }
    // Functions, because the text holds "$" signs, which mean something in a replacement.
    page.source = page.source
      .replace(/\s*<script type="module"[^>]*><\/script>/, '')
      .replace(/\s*<link rel="(?:stylesheet|modulepreload)"[^>]*>/g, '')
      .replace('</head>', () => `<style>${styles.replace(/<\/style/gi, '<\\/style')}</style>\n  </head>`)
      .replace('</body>', () => `<script type="module">${scripts[0].code.replace(/<\/script/gi, '<\\/script')}</script>\n  </body>`);
    for (const file of files) delete bundle[file.fileName];
  },
};

export default defineConfig({
  root: import.meta.dirname,
  plugins: [vue(), oneFile],
  // Added to what the dashboard's own build made.
  build: { outDir: 'dist', emptyOutDir: false, cssCodeSplit: false, rollupOptions: { input: `${import.meta.dirname}/phone.html` } },
});
