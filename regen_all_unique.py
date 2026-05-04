#!/usr/bin/env python3
"""Regenerate all narration SVGs with term-specific sentences — no shared generic targets."""

import json, os, re, time, urllib.request

WIKI_DIR = "data/atari_dqn/wiki/"
NARR_JSON = "data/atari_dqn/narration_images.json"
API_URL = "http://localhost:8003/render"

# Each sentence crafted to produce a DISTINCT pair of nodes for that term.
# Verbs from SVGGPT's VERB_RELATION_MAP used throughout.
SENTENCES = {
    "a":                         "The variable a represents a legal game action selected by the agent.",
    "action":                    "An action causes a state transition and produces an immediate reward.",
    "action-value function":     "The action-value function measures expected cumulative reward for state-action pairs.",
    "actions":                   "Actions cause state transitions in the environment during gameplay.",
    "agent":                     "The agent uses a Q-network to select actions that maximize future reward.",
    "algorithm":                 "The Q-learning algorithm uses experience replay to stabilize training.",
    "arcade learning environment": "The Arcade Learning Environment contains 49 Atari games for benchmarking RL agents.",
    "atari 2600":                "The Atari 2600 contains diverse games that require different control strategies.",
    "atari emulator":            "The Atari emulator uses a game ROM to produce pixel frames and reward signals.",
    "behaviour distribution":    "Behaviour distribution has correlated transitions that require decorrelation.",
    "behaviours":                "New behaviours cause the data distribution to shift during learning.",
    "complex rl environments":   "Complex RL environments require agents to learn diverse control strategies.",
    "computer vision":           "Computer vision uses convolutional networks to recognize visual patterns in images.",
    "control policies":          "Control policies use Q-values to map game states to optimal actions.",
    "control policy":            "A control policy uses state observations to select optimal game actions.",
    "convergence":               "Convergence requires Q-values to satisfy the Bellman optimality equation.",
    "convolutional network":     "A convolutional network uses shared weight filters to extract visual features.",
    "correlated data":           "Correlated data causes instability during deep Q-network training.",
    "current screen":            "The current screen has pixel observations that represent the game state.",
    "current situation":         "The current situation requires the agent to select the action with maximum Q-value.",
    "data distribution":         "The data distribution has transitions that change as the agent learns new behaviours.",
    "deep learning":             "Deep learning uses convolutional networks to learn from raw pixel observations.",
    "delay":                     "Delay requires the agent to associate past actions with future rewards.",
    "discounted return":         "Discounted return uses factor gamma to reduce the weight of distant rewards.",
    "e":                         "The environment E produces reward signals in response to agent actions.",
    "emulator":                  "The Atari emulator uses game ROM code to produce screen frames and rewards.",
    "emulator states":           "Emulator states have internal variables the agent cannot directly observe.",
    "environment":               "The environment produces reward signals in response to each agent action.",
    "expectations":              "Expectations measure the average reward under the current policy.",
    "expected return":           "Expected return measures cumulative discounted reward from a given state.",
    "expected value":            "Expected value measures the probability-weighted average of future rewards.",
    "experience replay":         "Experience replay uses random sampling from memory to reduce data correlations.",
    "expert human player":       "The expert human player uses game knowledge to achieve professional-level scores.",
    "factor":                    "The discount factor gamma reduces the influence of distant future rewards.",
    "feature representation":    "Feature representation requires high-level abstractions to generalize across states.",
    "feedback":                  "Score feedback requires the agent to consider the full prior action sequence.",
    "finite number":             "A finite number of time-steps requires all game sequences to terminate.",
    "fixed distribution":        "A fixed distribution requires training data to remain statistically stationary.",
    "function approximator":     "A function approximator uses parameters to represent the Q-value function.",
    "future rewards":            "Future rewards use the discount factor gamma to reduce their contribution.",
    "game score":                "The game score measures cumulative reward earned during the episode.",
    "game strategies":           "Game strategies require planning sequences of actions to maximize score.",
    "games":                     "Atari games require agents to learn optimal strategies from pixel observations.",
    "generalisation":            "Generalisation requires the network to handle previously unseen game states.",
    "hand-crafted features":     "Hand-crafted features require domain expert knowledge to design and engineer.",
    "handlabelled training data":"Handlabelled training data requires human annotators to label each example.",
    "high dimensional visual input": "High-dimensional visual input requires convolutional networks to process efficiently.",
    "high-level features":       "High-level features require raw sensory data to extract semantic structure.",
    "identity":                  "The Bellman identity requires Q-values to equal reward plus discounted next Q-value.",
    "image":                     "Each game image has 84x84 grayscale pixel values used as network input.",
    "images":                    "Game images have pixel observations that the convolutional network processes.",
    "independence":              "Independence requires training samples to be uncorrelated across time steps.",
    "internal state":            "Internal state has all emulator variables that fully describe the current game.",
    "iteration":                 "Each training iteration uses a new set of target values for the Q-network.",
    "iterative update":          "Iterative update uses gradient descent to minimize the temporal difference error.",
    "legal game actions":        "Legal game actions require the agent to select one from a fixed discrete set.",
    "limit":                     "The convergence limit requires Q-values to reach their Bellman optimal values.",
    "linear function approximator": "A linear function approximator uses weight vectors to estimate Q-values.",
    "linear value functions":    "Linear value functions use hand-crafted features to approximate state values.",
    "markov decision process":   "A Markov decision process has states, actions, transitions, and reward functions.",
    "max":                       "The max operator requires selecting the action with the highest Q-value.",
    "maximum expected return":   "Maximum expected return measures the optimal cumulative reward from a state.",
    "mdp":                       "An MDP has states, actions, and transitions that produce reward signals.",
    "minimisation":              "Loss minimisation uses gradient descent to improve Q-value predictions.",
    "multilayer perceptron":     "A multilayer perceptron uses fully-connected layers to approximate value functions.",
    "network architecture":      "The network architecture has three convolutional layers followed by two fully-connected layers.",
    "network weights":           "Network weights require gradient updates during Q-learning training iterations.",
    "non-linear function approximator": "A non-linear function approximator uses deep networks to represent Q-values.",
    "non-stationary distributions": "Non-stationary distributions cause instability in deep Q-learning training.",
    "observations":              "Game observations have pixel values from the current and previous frames.",
    "optimal action-value function": "The optimal action-value function measures maximum expected return for each state-action pair.",
    "optimal value":             "Optimal value requires the Bellman equation to hold for all state-action pairs.",
    "optimising":                "Optimising uses stochastic gradient descent to minimize the Q-learning loss.",
    "parameters":                "Network parameters require updating to minimize temporal difference prediction error.",
    "partially observed":        "A partially observed game requires the agent to use a history of frames.",
    "pixel values":              "Pixel values have grayscale intensities that represent the current game screen.",
    "policy representations":    "Policy representations use hand-crafted features to map game states to actions.",
    "probability distribution":  "The probability distribution measures likelihood of each next state given the action.",
    "q(s, a; θ)":                "The Q-network uses parameters θ to estimate the action-value function.",
    "q-network":                 "The Q-network uses convolutional layers to estimate action-value functions.",
    "q∗ (s, a)":                 "Q-star measures the maximum expected return from a state-action pair.",
    "raw video data":            "Raw video data has pixel frames captured directly from the Atari emulator.",
    "reward":                    "Reward measures the game score change produced by the agent action.",
    "rewards":                   "Rewards measure the quality of actions taken during game play.",
    "rgb video":                 "RGB video has color pixel frames that the agent preprocesses to grayscale.",
    "rl algorithms":             "RL algorithms use value functions to learn optimal control policies.",
    "samples":                   "Training samples require random selection from the experience replay buffer.",
    "scalar reward signal":      "Scalar reward equals the game score change after each agent action.",
    "screenshots":               "Game screenshots have pixel observations used to evaluate the trained Q-network.",
    "sensory data":              "Sensory data has raw pixel observations the network uses as input.",
    "sequence":                  "A game sequence has actions and observations that define the agent's history.",
    "sequence of actions":       "A sequence of actions requires the agent to plan multi-step game strategies.",
    "sequences":                 "Training sequences have correlated transitions that require experience replay.",
    "sequences of actions":      "Sequences of actions require multi-step planning to maximize future reward.",
    "speech recognition":        "Speech recognition uses recurrent networks to convert audio sequences to text.",
    "state":                     "The game state has all information needed to select the optimal action.",
    "state representation":      "State representation uses the last four frames as the agent's input.",
    "strategy":                  "The game strategy requires selecting actions that maximize cumulative reward.",
    "supervised learning":       "Supervised learning uses labeled training data to update network weights.",
    "target":                    "The regression target measures expected return used in Q-learning updates.",
    "targets":                   "Q-learning targets require fixed network weights to compute stable values.",
    "tasks":                     "Atari tasks require agents to maximize game score from raw pixel input.",
    "time":                      "Game time has action and observation sequences that define the agent history.",
    "time-step":                 "At each time-step the agent selects one action from the legal action set.",
    "time-steps":                "Time-steps have observations and actions collected during gameplay.",
    "timesteps":                 "Each timestep has the current observation and the reward received.",
    "training":                  "Training uses Q-learning with experience replay to update the network weights.",
    "training distribution":     "Training distribution has experience samples used to update the Q-network weights.",
    "transitions":               "Transitions have state, action, reward, and next-state tuples in replay memory.",
    "value function":            "The value function measures expected return for each state and action pair.",
    "value iteration":           "Value iteration uses the Bellman equation to compute optimal Q-values.",
    "weights":                   "Network weights require gradient updates to minimize the temporal difference error.",
    "xt":                        "xt has the preprocessed game image at timestep t as the agent observation.",
    "γ":                         "Discount factor gamma reduces the weight of future rewards in return estimates.",
}


def tight_viewbox(svg_text: str, pad: int = 20) -> str:
    text = re.sub(r'<defs>.*?</defs>', '', svg_text, flags=re.DOTALL)
    min_x = min_y = float('inf')
    max_x = max_y = float('-inf')
    for m in re.finditer(r'<rect[^>]+>', text):
        tag = m.group()
        def attr(name):
            ma = re.search(rf'\b{name}="([^"]+)"', tag)
            return float(ma.group(1)) if ma else None
        x, y, w, h = attr('x'), attr('y'), attr('width'), attr('height')
        if None not in (x, y, w, h):
            min_x = min(min_x, x); min_y = min(min_y, y)
            max_x = max(max_x, x + w); max_y = max(max_y, y + h)
    for m in re.finditer(r'<line[^>]+>', text):
        tag = m.group()
        def attr(name):
            ma = re.search(rf'\b{name}="([^"]+)"', tag)
            return float(ma.group(1)) if ma else None
        for x in [attr('x1'), attr('x2')]:
            if x is not None: min_x = min(min_x, x); max_x = max(max_x, x)
        for y in [attr('y1'), attr('y2')]:
            if y is not None: min_y = min(min_y, y); max_y = max(max_y, y)
    if min_x == float('inf'):
        return svg_text
    vx, vy = min_x - pad, min_y - pad
    vw = (max_x - min_x) + 2 * pad
    vh = (max_y - min_y) + 2 * pad
    svg_text = re.sub(r'\bwidth="[^"]+"', f'width="{vw:g}"', svg_text, count=1)
    svg_text = re.sub(r'\bheight="[^"]+"', f'height="{vh:g}"', svg_text, count=1)
    svg_text = re.sub(r'\bviewBox="[^"]+"', f'viewBox="{vx:g} {vy:g} {vw:g} {vh:g}"', svg_text, count=1)
    return svg_text


SESSION_URL = "http://localhost:8003/render/session/{sid}"
DELETE_URL  = "http://localhost:8003/session/{sid}"


def call_api(text: str, uid: str, session_id: str | None = None):
    if session_id:
        url = SESSION_URL.format(sid=urllib.request.quote(session_id, safe=""))
    else:
        url = API_URL
    payload = json.dumps({"text": text, "utterance_id": uid}).encode()
    req = urllib.request.Request(url, data=payload,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.load(resp)
    except Exception as e:
        print(f"  API error: {e}")
        return None


def clear_session(session_id: str):
    url = DELETE_URL.format(sid=urllib.request.quote(session_id, safe=""))
    try:
        req = urllib.request.Request(url, method="DELETE")
        with urllib.request.urlopen(req, timeout=5):
            pass
    except Exception:
        pass


def build_subtitle_clusters(sentences_keys, subtitles_path: str):
    """Union-find grouping of terms that co-appear in any subtitle."""
    try:
        with open(subtitles_path) as f:
            subs = json.load(f)
    except Exception:
        return {t: t for t in sentences_keys}   # each term is its own cluster

    parent = {t: t for t in sentences_keys}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        parent[find(a)] = find(b)

    for sub in subs:
        if not isinstance(sub, dict) or sub.get("cmd") != "subtitle":
            continue
        text = sub["text"].lower()
        found = [t for t in sentences_keys if t.lower() in text]
        for i in range(1, len(found)):
            union(found[0], found[i])

    return parent


def first_subtitle_time(term: str, subtitles: list) -> float:
    """Return earliest subtitle timestamp where this term appears."""
    for sub in subtitles:
        if isinstance(sub, dict) and sub.get("cmd") == "subtitle":
            if term.lower() in sub["text"].lower():
                return sub["time"]
    return float("inf")


def main():
    with open(NARR_JSON) as f:
        data = json.load(f)
    term_images = data["termImages"]

    # Collect only the "generated" terms we have sentences for.
    active: dict[str, dict] = {
        t: info
        for t, info in term_images.items()
        if info.get("source") == "generated" and t in SENTENCES
    }

    # Load subtitles for cluster ordering.
    subs_path = os.path.join(os.path.dirname(NARR_JSON), "subtitles.json")
    try:
        with open(subs_path) as f:
            subs = json.load(f)
    except Exception:
        subs = []

    # Build co-appearance clusters via union-find.
    parent = build_subtitle_clusters(list(active.keys()), subs_path)
    clusters: dict[str, list[str]] = {}
    for term in active:
        root = parent[term]
        while parent[root] != root:
            root = parent[root]
        clusters.setdefault(root, []).append(term)

    # Within each cluster, sort terms by first subtitle appearance.
    for terms in clusters.values():
        terms.sort(key=lambda t: first_subtitle_time(t, subs))

    updated = skipped = no_edge = 0
    for cluster_root, terms in sorted(clusters.items()):
        multi = len(terms) > 1
        session_id = "grp_" + re.sub(r"[^a-z0-9]+", "_", cluster_root.lower()).strip("_") if multi else None
        if multi:
            print(f"[session {session_id}] {terms}")

        for term in terms:
            info = active[term]
            fpath = os.path.join(WIKI_DIR, info["file"])
            sentence = SENTENCES[term]
            uid = "s_" + re.sub(r"[^a-z0-9]+", "_", term.lower()).strip("_")
            result = call_api(sentence, uid, session_id=session_id)
            if not result:
                print(f"  SKIP (api fail): {term!r}")
                skipped += 1
                continue
            svg = result.get("svg", "")
            if "data-eid" not in svg:
                print(f"  No edges: {term!r}")
                no_edge += 1
                continue
            svg = tight_viewbox(svg)
            with open(fpath, "w") as f:
                f.write(svg)
            updated += 1
            print(f"  ✓ {term!r}")
            time.sleep(0.05)

        if session_id:
            clear_session(session_id)

    print(f"\nUpdated: {updated}, no_edge: {no_edge}, skipped: {skipped}")


if __name__ == "__main__":
    main()
