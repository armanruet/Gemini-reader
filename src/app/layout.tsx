import type { Metadata } from 'next';
import 'katex/dist/katex.min.css';
import './globals.css';

export const metadata: Metadata = {
  title: 'Gemini Reader — Interactive Multimodal Reader',
  description:
    'Read PDFs, DOCX, Markdown, and webpages with Gemini multimodal chat and immersive reading mode.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="font-sans antialiased overflow-hidden">
        {children}
      </body>
    </html>
  );
}
