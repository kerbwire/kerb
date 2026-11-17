import animate from 'tailwindcss-animate';
export default {content:['./index.html','./src/**/*.{ts,tsx}'],theme:{extend:{fontFamily:{sans:['Inter','sans-serif'],serif:['Instrument Serif','serif']},colors:{background:'hsl(var(--background))',foreground:'hsl(var(--foreground))',border:'hsl(var(--border))'}}},plugins:[animate]};
