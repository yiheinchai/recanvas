export default function About() {
  return (
    <article className="prose">
      <h1>About</h1>
      <p>These pictures were drawn by a script. This page is loaded on demand.</p>
      <figure><img src={new URL('./images/hills.svg', import.meta.url).href} alt="Hills" width={320} height={200} /><figcaption>An SVG file shown with an <code>img</code> element.</figcaption></figure>
    </article>
  );
}
