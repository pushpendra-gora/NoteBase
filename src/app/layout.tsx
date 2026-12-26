import type { Metadata, Viewport } from 'next';
import './globals.css';
import ServiceWorkerRegistrar from '../components/ServiceWorkerRegistrar';

export const metadata: Metadata = {
  metadataBase: new URL('https://notebase-sigma.vercel.app'),
  title: 'NoteBase | Student Resource & Notes Portal',
  description: 'Instant access to verified handwritten notes, PYQs, and lectures on NoteBase.',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'NoteBase',
  },
  icons: {
    icon: [
      { url: '/favicon.ico?v=4', sizes: 'any' },
      { url: '/icon.png?v=4', type: 'image/png' },
    ],
    shortcut: '/favicon.ico?v=4',
    apple: '/icon.png?v=4',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
  themeColor: '#ffffff',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="icon" href="/favicon.ico?v=4" sizes="any" />
        <link rel="icon" href="/icon.png?v=4" type="image/png" />
        <link rel="apple-touch-icon" href="/icon.png?v=4" />
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var t=localStorage.getItem('notebase_theme');if(t==='dark'){var r=document.documentElement;r.classList.add('dark');r.setAttribute('data-theme','dark');r.style.colorScheme='dark';}}catch(e){}})();",
          }}
        />
      </head>
      <body className="min-h-screen bg-slate-50 dark:bg-black text-slate-800 dark:text-zinc-100 antialiased selection:bg-slate-200 dark:selection:bg-zinc-800">
        <ServiceWorkerRegistrar />
        {children}
      </body>
    </html>
  );
}
