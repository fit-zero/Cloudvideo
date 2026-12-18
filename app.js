const fallbackImage = "./assets/card-travel.svg";

const videos = [
  {
    title: "Above the Clouds",
    creator: "Maya Chen",
    category: "travel",
    views: "2.4M",
    duration: "12:48",
    age: "2 days ago",
    image: "./assets/card-travel.svg",
  },
  {
    title: "Ocean of Silence",
    creator: "Theo Rivers",
    category: "nature",
    views: "1.8M",
    duration: "08:32",
    age: "5 days ago",
    image: "./assets/card-ocean.svg",
  },
  {
    title: "Neon Nights",
    creator: "Studio Mono",
    category: "music",
    views: "985K",
    duration: "04:16",
    age: "1 week ago",
    image: "./assets/card-neon.svg",
  },
  {
    title: "Desert Lines",
    creator: "Noah Studio",
    category: "design",
    views: "742K",
    duration: "06:55",
    age: "1 week ago",
    image: "./assets/card-desert.svg",
  },
];

const grid = document.querySelector("#videoGrid");
const searchInput = document.querySelector("#searchInput");
const emptyState = document.querySelector("#emptyState");
const playerDialog = document.querySelector("#playerDialog");
const playerShell = document.querySelector("#playerShell");

function renderVideos(items) {
  grid.innerHTML = items.map((video, index) => `
    <article class="video-card">
      <button class="thumbnail" data-index="${index}" aria-label="Play ${video.title}">
        <img src="${video.image}" alt="${video.title}" loading="lazy" />
        <span class="card-play" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="m9 7 8 5-8 5V7Z"/></svg>
        </span>
        <span class="duration">${video.duration}</span>
      </button>
      <div class="video-info">
        <span class="creator-avatar" aria-hidden="true">${video.creator.split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</span>
        <div class="video-copy">
          <p class="video-title">${video.title}</p>
          <p class="video-meta">${video.creator} · ${video.views} views · ${video.age}</p>
        </div>
      </div>
    </article>
  `).join("");

  emptyState.hidden = items.length !== 0;

  grid.querySelectorAll(".thumbnail").forEach((button) => {
    button.addEventListener("click", () => openPlayer(items[Number(button.dataset.index)]));
  });
}

function openPlayer(video) {
  if (video?.url) {
    const embedUrl = video.url.replace("watch?v=", "embed/");
    playerShell.innerHTML = `<iframe src="${embedUrl}" title="${video.title}" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`;
  } else {
    playerShell.innerHTML = `<img src="${video?.image || fallbackImage}" alt="${video?.title || "CloudVideo"}" />`;
  }
  playerDialog.showModal();
}

searchInput.addEventListener("input", () => {
  const query = searchInput.value.trim().toLowerCase();
  const filtered = videos.filter((video) =>
    `${video.title} ${video.creator} ${video.category}`.toLowerCase().includes(query)
  );
  renderVideos(filtered);
});

document.querySelectorAll(".nav-link").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".nav-link").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    const category = button.dataset.category;
    renderVideos(category === "all" ? videos : category === "popular" ? [...videos].sort((a, b) => b.views.localeCompare(a.views)) : videos.slice(0, 2));
  });
});

document.querySelector("#heroPlay").addEventListener("click", () => openPlayer(videos[0]));
document.querySelector("#closeDialog").addEventListener("click", () => playerDialog.close());
document.querySelector("#viewAll").addEventListener("click", () => {
  searchInput.value = "";
  document.querySelector(".nav-link[data-category='all']").click();
  document.querySelector(".content-section").scrollIntoView();
});

const uploadDialog = document.querySelector("#uploadDialog");
document.querySelector("#uploadButton").addEventListener("click", () => uploadDialog.showModal());
document.querySelector("#closeUpload").addEventListener("click", () => uploadDialog.close());

document.querySelector("#uploadForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const title = form.get("title").trim();
  const creator = form.get("creator").trim();
  const category = form.get("category");
  const url = form.get("url").trim();

  if (!title || !creator) return;

  videos.unshift({
    title,
    creator,
    category,
    url,
    views: "0",
    duration: "NEW",
    age: "Just now",
    image: fallbackImage,
  });

  event.currentTarget.reset();
  uploadDialog.close();
  renderVideos(videos);
  document.querySelector(".content-section").scrollIntoView();
});
