import type { MetadataRoute } from "next";
import { channel } from "@/lib/channel";

/** What a phone uses when somebody adds the site to their home screen: it opens on today's word. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${channel.name} - Word of the Day`,
    short_name: channel.name,
    description: channel.site.description,
    start_url: "/word",
    display: "standalone",
    background_color: channel.palette.background,
    theme_color: channel.palette.background,
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
