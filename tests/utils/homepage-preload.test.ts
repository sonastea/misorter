import { expect, test } from "bun:test";
import {
  homepagePreload,
  inlineLiteral,
} from "../../scripts/homepage-preload-plugin";

type Hooks = {
  configResolved: (config: object) => void;
  transformIndexHtml: {
    handler: (
      html: string,
      ctx: { bundle: Record<string, unknown> }
    ) => { children: string }[];
  };
};

/** The inline script the plugin injects for a build with these settings. */
function inlineScript(base: string, apiHost: string, file = "index-a1.js") {
  const plugin = homepagePreload() as unknown as Hooks;
  plugin.configResolved({ base, env: { VITE_API_URL: apiHost } });
  const [tag] = plugin.transformIndexHtml.handler("", {
    bundle: {
      [file]: {
        type: "chunk",
        fileName: file,
        imports: [],
        modules: { "/app/src/routes/index.tsx?tsr-split=component": {} },
      },
    },
  });
  return tag.children;
}

test("build literals can't end the script or open an HTML comment", () => {
  const hostile = "x</script><!--<script>\u2028\u2029";
  expect(inlineLiteral(hostile)).toBe(
    '"x\\u003c/script>\\u003c!--\\u003cscript>\\u2028\\u2029"'
  );
  // Still the same value once evaluated.
  expect(new Function(`return ${inlineLiteral(hostile)}`)()).toBe(hostile);

  const script = inlineScript(
    "/</script><!--/",
    "api.example</SCRIPT>",
    "a\u2028</script>.js"
  );
  expect(script).not.toMatch(/<\/script|<!--/i);
  expect(script).not.toMatch(/[\u2028\u2029]/);
  expect(script).toContain('"https://api.example\\u003c/SCRIPT>/trpc/');
});

test("an ordinary build injects plain literals", () => {
  const script = inlineScript("/", "");
  expect(script).toContain('location.pathname === "/"');
  expect(script).toContain('["/index-a1.js"]');
  expect(script).toContain('"/trpc/listing.get?input="');
});
