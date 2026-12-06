declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}

declare module '*.webp' {
  const image: { src: string };
  export default image;
}
