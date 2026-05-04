#!/usr/bin/env python3
"""Generate one merged SVG per subtitle using SVGGPT session accumulation."""

import json, os, re, time, urllib.request, urllib.parse

WIKI_DIR = "data/atari_dqn/wiki/"
NARR_JSON = "data/atari_dqn/narration_images.json"
API_RENDER = "http://localhost:8003/render/session/{sid}"
API_DELETE = "http://localhost:8003/session/{sid}"

# Term → sentence (same as regen_all_unique.py)
SENTENCES = {
    "a": "Action a causes a state transition and produces a scalar reward.",
    "action": "An action causes a state transition and produces an immediate reward.",
    "action-value function": "The action-value function equals expected reward for choosing action in state.",
    "actions": "Actions cause state transitions in the environment during gameplay.",
    "agent": "The agent uses a Q-network to select actions that maximize future reward.",
    "algorithm": "The Q-learning algorithm uses experience replay to stabilize training.",
    "arcade learning environment": "The Arcade Learning Environment has 49 Atari game environments for RL research.",
    "atari 2600": "The Atari 2600 has dozens of games that require different playing strategies.",
    "atari emulator": "The Atari emulator uses a game ROM to produce pixel frames and reward signals.",
    "behaviour distribution": "Behaviour distribution has correlated transitions that require decorrelation.",
    "behaviours": "New behaviours cause the data distribution to shift during learning.",
    "complex rl environments": "Complex RL environments require agents to learn diverse control strategies.",
    "computer vision": "Computer vision uses convolutional networks to recognize visual patterns.",
    "control policies": "Control policies use Q-values to map game states to optimal actions.",
    "control policy": "A control policy uses state observations to select optimal game actions.",
    "convergence": "Convergence requires Q-values to satisfy the Bellman optimality equation.",
    "convolutional network": "A convolutional network uses shared weight filters to extract visual features.",
    "correlated data": "Correlated data causes instability during deep Q-network training.",
    "current screen": "The current screen has pixel observations that represent the game state.",
    "current situation": "The current situation requires the agent to select the action with maximum Q-value.",
    "data distribution": "The data distribution has transitions that change as the agent learns.",
    "deep learning": "Deep learning uses convolutional networks to learn from raw pixel observations.",
    "delay": "Delay requires the agent to associate past actions with future rewards.",
    "discounted return": "Discounted return uses factor gamma to reduce the weight of distant rewards.",
    "e": "The environment E produces reward signals in response to agent actions.",
    "emulator": "The Atari emulator uses game ROM code to produce screen frames and rewards.",
    "emulator states": "Emulator states have internal variables the agent cannot directly observe.",
    "environment": "The environment produces reward signals in response to each agent action.",
    "expectations": "Expectations measure the average reward under the current policy.",
    "expected return": "Expected return equals the discounted sum of future rewards from a state.",
    "expected value": "Expected value measures probability-weighted average of future rewards.",
    "experience replay": "Experience replay uses random sampling from memory to reduce data correlations.",
    "expert human player": "The expert human player uses game knowledge to achieve high scores.",
    "factor": "The discount factor gamma reduces the influence of distant future rewards.",
    "feature representation": "Feature representation requires high-level abstractions to generalize across states.",
    "feedback": "Score feedback requires the agent to consider the full action history.",
    "finite number": "A finite number of time-steps requires all game sequences to terminate.",
    "fixed distribution": "A fixed distribution requires training data to remain statistically stationary.",
    "function approximator": "A function approximator uses parameters to represent the Q-value function.",
    "future rewards": "Future rewards use the discount factor to reduce their contribution.",
    "game score": "The game score measures cumulative reward earned during the episode.",
    "game strategies": "Game strategies require planning action sequences to maximize score.",
    "games": "Atari games require agents to learn strategies from pixel observations.",
    "generalisation": "Generalisation requires the network to handle previously unseen game states.",
    "hand-crafted features": "Hand-crafted features require domain expert knowledge to engineer.",
    "handlabelled training data": "Handlabelled training data requires human annotators to label examples.",
    "high dimensional visual input": "High-dimensional visual input requires convolutional networks to process.",
    "high-level features": "High-level features require raw sensory data to extract semantic structure.",
    "identity": "The Bellman identity requires Q-values to equal reward plus discounted future Q.",
    "image": "Each game image has 84x84 grayscale pixel values as network input.",
    "images": "Game images have pixel observations the convolutional network processes.",
    "independence": "Independence requires training samples to be uncorrelated across time steps.",
    "internal state": "Internal state has all emulator variables that fully describe the game.",
    "iteration": "Each training iteration uses a new set of target values for the Q-network.",
    "iterative update": "Iterative update uses gradient descent to minimize prediction error.",
    "legal game actions": "Legal game actions require the agent to select one from a fixed discrete set.",
    "limit": "The convergence limit requires Q-values to reach Bellman optimal values.",
    "linear function approximator": "A linear function approximator uses weight vectors to estimate Q-values.",
    "linear value functions": "Linear value functions use hand-crafted features to approximate state values.",
    "markov decision process": "A Markov decision process has states, actions, transitions, and reward functions.",
    "max": "The max operator requires selecting the action with the highest Q-value.",
    "maximum expected return": "Maximum expected return equals the best cumulative reward from a given state.",
    "mdp": "An MDP has states, actions, and transitions that produce reward signals.",
    "minimisation": "Loss minimisation uses gradient descent to improve Q-value predictions.",
    "multilayer perceptron": "A multilayer perceptron uses fully-connected layers to approximate value functions.",
    "network architecture": "The network architecture has convolutional layers and fully-connected layers.",
    "network weights": "Network weights require gradient updates during Q-learning training.",
    "non-linear function approximator": "A non-linear function approximator uses deep networks to represent Q-values.",
    "non-stationary distributions": "Non-stationary distributions cause instability in deep Q-learning training.",
    "observations": "Game observations have pixel values from the current and previous frames.",
    "optimal action-value function": "Optimal action-value function equals maximum expected reward from state-action pairs.",
    "optimal value": "Optimal value requires the Bellman equation to hold for all state-action pairs.",
    "optimising": "Optimising uses stochastic gradient descent to minimize the Q-learning loss.",
    "parameters": "Network parameters require updating to minimize temporal difference error.",
    "partially observed": "A partially observed game requires the agent to use a history of frames.",
    "pixel values": "Pixel values have grayscale intensities that represent the game screen.",
    "policy representations": "Policy representations use hand-crafted features to map game states to actions.",
    "probability distribution": "The probability distribution has weights over possible next states and rewards.",
    "q(s, a; θ)": "The Q-network uses parameters θ to estimate action-value functions.",
    "q-network": "The Q-network uses convolutional layers to estimate action-value functions.",
    "q∗ (s, a)": "Q-star equals maximum expected return from state s taking action a.",
    "raw video data": "Raw video data has pixel frames captured from the Atari game emulator.",
    "reward": "Reward equals the game score change after the agent selects an action.",
    "rewards": "Rewards measure the quality of actions taken during game play.",
    "rgb video": "RGB video has color pixel frames the agent preprocesses to grayscale.",
    "rl algorithms": "RL algorithms use value functions to learn optimal control policies.",
    "samples": "Training samples require random selection from the experience replay buffer.",
    "scalar reward signal": "Scalar reward equals the game score change after each agent action.",
    "screenshots": "Game screenshots have pixel observations used to evaluate the Q-network.",
    "sensory data": "Sensory data has raw pixel observations the network uses as input.",
    "sequence": "A game sequence has actions and observations that define agent history.",
    "sequence of actions": "A sequence of actions requires the agent to plan multi-step strategies.",
    "sequences": "Training sequences have correlated transitions that require experience replay.",
    "sequences of actions": "Sequences of actions require multi-step planning to maximize reward.",
    "speech recognition": "Speech recognition uses recurrent networks to convert audio to text.",
    "state": "The game state has all information needed to select the optimal action.",
    "state representation": "State representation uses the last four frames as the agent input.",
    "strategy": "The game strategy requires selecting actions that maximize cumulative reward.",
    "supervised learning": "Supervised learning uses labeled training data to update network weights.",
    "target": "The regression target measures expected return used in Q-learning updates.",
    "targets": "Q-learning targets require fixed network weights to compute stable values.",
    "tasks": "Atari tasks require agents to maximize score from raw pixel input.",
    "time": "Game time has action and observation sequences defining the agent history.",
    "time-step": "Each time-step has one agent action and one reward from the environment.",
    "time-steps": "Time-steps have observations and actions collected during gameplay.",
    "timesteps": "Each timestep has the current observation and the reward received.",
    "training": "Training uses Q-learning with experience replay to update network weights.",
    "training distribution": "Training distribution has experience samples used to update Q-network weights.",
    "transitions": "Transitions have state, action, reward, and next-state tuples in replay memory.",
    "value function": "Value function equals expected cumulative reward from the current state.",
    "value iteration": "Value iteration uses the Bellman equation to compute optimal Q-values.",
    "weights": "Network weights require gradient updates to minimize temporal difference error.",
    "xt": "xt has the preprocessed game image at timestep t as agent observation.",
    "γ": "Discount factor gamma reduces the weight of future rewards in return estimates.",
}


def tight_viewbox(svg_text: str, pad: int = 40) -> str:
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


def api_session(sid: str, text: str) -> str | None:
    url = API_RENDER.format(sid=urllib.parse.quote(sid))
    payload = json.dumps({"text": text, "utterance_id": sid}).encode()
    req = urllib.request.Request(url, data=payload,
                                  headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.load(resp).get("svg", "")
    except Exception as e:
        print(f"  session API error: {e}")
        return None


def api_delete(sid: str) -> None:
    url = API_DELETE.format(sid=urllib.parse.quote(sid))
    req = urllib.request.Request(url, method="DELETE")
    try:
        urllib.request.urlopen(req, timeout=5)
    except Exception:
        pass


def main():
    import sys, os
    sys.path.insert(0, os.path.dirname(__file__))
    from subtitle_paraphrases import SUBTITLE_SENTENCES

    with open(NARR_JSON) as f:
        data = json.load(f)
    sub_terms = data["subTerms"]

    generated = 0
    for idx, terms in enumerate(sub_terms):
        gen_terms = [t for t in terms if t in SENTENCES]
        paraphrases = SUBTITLE_SENTENCES.get(idx, [])
        if not gen_terms and not paraphrases:
            continue

        sid = f"sub_{idx}"
        api_delete(sid)

        last_svg = None

        # 1. Feed subtitle paraphrase sentences first — captures the narrative
        for sent in paraphrases:
            svg = api_session(sid, sent)
            if svg and "data-eid" in svg:
                last_svg = svg
            time.sleep(0.05)

        # 2. Supplement with term-specific sentences to fill in missing nodes
        for term in gen_terms:
            sentence = SENTENCES[term]
            svg = api_session(sid, sentence)
            if svg and "data-eid" in svg:
                last_svg = svg
            time.sleep(0.05)

        api_delete(sid)

        if not last_svg:
            continue

        last_svg = tight_viewbox(last_svg)
        fname = f"narr_sub_{idx}.svg"
        fpath = os.path.join(WIKI_DIR, fname)
        with open(fpath, "w") as f:
            f.write(last_svg)
        print(f"  sub {idx} ({len(paraphrases)} paraphrases + {len(gen_terms)} terms)")
        generated += 1

    print(f"\nGenerated {generated} subtitle SVGs")

    # Store subtitle SVG map in narration_images.json
    data["subSvgs"] = {}
    for idx, terms in enumerate(sub_terms):
        fname = f"narr_sub_{idx}.svg"
        if os.path.exists(os.path.join(WIKI_DIR, fname)):
            data["subSvgs"][str(idx)] = fname

    with open(NARR_JSON, "w") as f:
        json.dump(data, f, indent=2)
    print(f"Updated {NARR_JSON} with subSvgs for {len(data['subSvgs'])} subtitles")


if __name__ == "__main__":
    main()
