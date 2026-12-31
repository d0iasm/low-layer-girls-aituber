// Draws the expression variants of the base illustration with the Gemini image model.
// Usage: node --env-file=.env scripts/avatar2d/generate_variants.cjs <folder with base.jpg> [blink,happy,a,i,u,e,o]
// The variants are written next to base.jpg; build_assets.py then cuts them into parts.
const fs=require("fs");
const S=process.argv[2];
const key=process.env.GEMINI_API_KEY;if(!key){console.error("GEMINI_API_KEY is not set (run with: node --env-file=.env ...)");process.exit(1)}
const base={inlineData:{mimeType:"image/jpeg",data:fs.readFileSync(S+"/base.jpg").toString("base64")}};
const pre="Edit this anime character illustration. Keep the character, pose, hair, clothes, colors, line art, framing and background exactly the same, pixel for pixel. Change ONLY the following on her face: ";
const V={
 blink:"both eyes are gently closed (simple downward-curved closed eyelid lines with lashes), as in a normal blink. The mouth stays the same small closed smile.",
 happy:"both eyes are closed in a happy smiling shape (upward-arched closed eyes like ^ ^). The mouth stays the same small closed smile.",
 a:"her mouth is wide open as when saying the Japanese vowel 'a' (large open oval mouth showing a little tongue). Eyes stay exactly the same.",
 i:"her mouth is stretched wide horizontally and only slightly open as when saying the Japanese vowel 'i' (wide narrow mouth showing teeth). Eyes stay exactly the same.",
 u:"her mouth is small, round and pursed as when saying the Japanese vowel 'u' (tiny round opening). Eyes stay exactly the same.",
 e:"her mouth is half open and moderately wide as when saying the Japanese vowel 'e'. Eyes stay exactly the same.",
 o:"her mouth is open in a medium-sized tall round 'o' shape as when saying the Japanese vowel 'o'. Eyes stay exactly the same.",
};
(async()=>{await Promise.all((process.argv[3]||Object.keys(V).join(",")).split(",").map(async k=>{
 const r=await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-image:generateContent",{method:"POST",headers:{"x-goog-api-key":key,"content-type":"application/json"},body:JSON.stringify({contents:[{parts:[base,{text:pre+V[k]}]}],generationConfig:{responseModalities:["IMAGE"],imageConfig:{aspectRatio:"3:4"}}})});
 const j=await r.json();
 if(!r.ok){console.log(k,"ERR",r.status,JSON.stringify(j).replaceAll(key,"***").slice(0,300));return}
 const p=(j.candidates?.[0]?.content?.parts||[]).find(p=>p.inlineData);
 if(!p){console.log(k,"no image",JSON.stringify(j).slice(0,200));return}
 fs.writeFileSync(`${S}/${k}.jpg`,Buffer.from(p.inlineData.data,"base64"));console.log(k,"ok");
}))})();
