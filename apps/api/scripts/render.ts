import { setTimeout as wait } from "node:timers/promises";

export async function deploy(service: string, token: string, sha: string) {
  const url = "https://api.render.com/v1/services/" + service + "/deploys";
  async function render(path: string, options?: RequestInit) {
    const response = await fetch(url + path, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
    });
    if (!response.ok) throw Error("Render HTTP " + response.status);
    return response.json();
  }
  const { id } = await render("", {
    method: "POST",
    body: JSON.stringify({ commitId: sha }),
  });
  if (typeof id !== "string" || !/^dep-[a-z0-9]+$/.test(id))
    throw Error("Нет ID выпуска");
  console.log(id);
  for (;;) {
    const current = await render("/" + id);
    if (current.id !== id || current.commit?.id !== sha)
      throw Error("Другой выпуск");
    if (current.status === "live") return;
    if (
      ![
        "created",
        "queued",
        "build_in_progress",
        "pre_deploy_in_progress",
        "update_in_progress",
      ].includes(current.status)
    )
      throw Error("Проверьте статус выпуска в Render");
    await wait(15000);
  }
}

if (import.meta.main) {
  const { SERVICE, TOKEN, GITHUB_SHA } = process.env;
  if (!SERVICE || !TOKEN || !GITHUB_SHA)
    throw Error("Не заданы параметры выпуска");
  await deploy(SERVICE, TOKEN, GITHUB_SHA);
}
