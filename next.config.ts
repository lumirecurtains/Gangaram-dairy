import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    formats: ["image/avif", "image/webp"],
    qualities: [60, 75],
    localPatterns: [
      { pathname: "/studio/dishes/butter-chicken.png", search: "" },
      { pathname: "/studio/dishes/butter-naan.png", search: "" },
      { pathname: "/studio/dishes/chicken-biryani.png", search: "" },
      { pathname: "/studio/dishes/dal-makhani.png", search: "" },
      { pathname: "/studio/dishes/mango-lassi.png", search: "" },
      { pathname: "/studio/dishes/paneer-tikka.png", search: "" },
      { pathname: "/studio/dishes/punjabi-samosa.png", search: "" },
      { pathname: "/studio/dishes/rasmalai.png", search: "" },
      { pathname: "/studio/dishes/shahi-paneer.png", search: "" },
      { pathname: "/studio/dishes/veg-biryani.png", search: "" },
      { pathname: "/studio/vessels/ceramic-plate.png", search: "" },
      { pathname: "/studio/vessels/kraft-box-open.png", search: "" },
      { pathname: "/studio/vessels/mithai-box-open.png", search: "" },
      { pathname: "/studio/avatars/boy-cool.png", search: "" },
      { pathname: "/studio/avatars/boy-heart.png", search: "" },
      { pathname: "/studio/avatars/boy-joy.png", search: "" },
      { pathname: "/studio/avatars/girl-blush.png", search: "" },
      { pathname: "/studio/avatars/girl-star.png", search: "" },
      { pathname: "/studio/avatars/girl-wink.png", search: "" },
    ],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "firebasestorage.googleapis.com",
      },
      {
        protocol: "https",
        hostname: "lh3.googleusercontent.com",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "plus.unsplash.com",
      },
    ],
  },
};

export default nextConfig;
