/** UI actions shared by local fixtures; never reaches a real desktop. */
export async function openWorkspaceControls(page){
  if(await page.locator('#workspace').isVisible()&&!await page.locator('#workspaceMenu').isVisible())await page.locator('#moreBtn').click();
}
/** Phones start with Connection settings collapsed, also after a resize to phone width: open it as a person would. The launcher has no such section. */
export async function openConnectionSettings(page){
  await openWorkspaceControls(page);
  if(await page.locator('#workspace').isVisible()&&!await page.locator('#workspaceAdvanced').evaluate(node=>node.open))await page.locator('#workspaceAdvanced > summary').click();
}
export async function endWorkspace(page){await openWorkspaceControls(page);await page.locator('#end').click();}
